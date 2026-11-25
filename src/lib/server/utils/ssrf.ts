/**
 * SSRF protection utilities for outbound HTTP requests.
 *
 * Validates that a URL does not resolve to a private/reserved IP address.
 *
 * Strang 2 Phase 2 (commit a1cf9c1, F-04-006 + F-03-005) introduced
 * `safeOutboundFetch` which combines this validation with connect-time
 * IP-pinning via a per-request undici Agent — closing the DNS-rebinding
 * TOCTOU window that was previously documented as "akzeptiertes
 * Restrisiko" (F-04-011). The earlier `redirect: 'error'`-only mitigation
 * is no longer the last line of defence: validated and connected IP are
 * now guaranteed to match. All new outbound HTTP code MUST go through
 * `safeOutboundFetch` rather than calling `validateWebhookUrl` + a bare
 * `fetch()` pair.
 *
 * Strang 2 Phase 3 collapses three previously divergent SSRF
 * implementations onto the single `assertSafeOutboundUrl` core. The named
 * wrappers (`validateWebhookUrl`, `validateUnfurlUrl`) configure subsystem-
 * specific knobs (extra blocked hosts, credentials policy) but share the
 * same private-IP list and DNS-resolve check.
 */
import { lookup } from 'node:dns/promises';
import { config } from '#lib/server/config.ts';

/**
 * Cloud-provider metadata endpoints that must never be reached even if a
 * curiously-resolved hostname maps to a non-private IP. Lowercase exact
 * match or `.suffix` match (e.g. `metadata.google.internal` blocks
 * `foo.metadata.google.internal` too).
 */
const CLOUD_METADATA_HOSTS: readonly string[] = [
	'metadata.google.internal',
	'169.254.169.254',
	'fd00:ec2::254',
	'[fd00:ec2::254]',
	'metadata.azure.internal',
	'metadata.oraclecloud.com',
];

/**
 * Hosts that should be blocked for the unfurl path on top of the standard
 * private-IP / cloud-metadata gates. `localhost` does not always resolve via
 * DNS in test environments, so we cover it explicitly. `.internal` is a
 * RFC-2606-style namespace conventionally used for intra-network services.
 */
const UNFURL_EXTRA_BLOCKED_HOSTS: readonly string[] = ['localhost', '.localhost', '.internal'];

/**
 * Checks whether an IP address is in a private/reserved range.
 * Covers: loopback, RFC-1918, link-local, cloud metadata, shared address space.
 */
export function isPrivateIp(ip: string): boolean {
	const trimmed = ip.trim();

	// IPv6 checks
	if (trimmed.includes(':')) {
		const lower = trimmed.replace(/^\[|\]$/g, '').toLowerCase();
		if (lower === '::1') return true; // loopback
		if (lower === '::') return true; // unspecified
		if (lower.startsWith('fe80:')) return true; // link-local
		if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
		if (lower.startsWith('::ffff:')) {
			// IPv4-mapped IPv6 — extract the v4 part
			const v4 = lower.slice(7);
			return isPrivateIpv4(v4);
		}
		return false;
	}

	return isPrivateIpv4(trimmed);
}

function isPrivateIpv4(ip: string): boolean {
	const ipv4Pattern = /^\d{1,3}(?:\.\d{1,3}){3}$/;
	if (!ipv4Pattern.test(ip)) return false;

	const parts = ip.split('.').map((x) => parseInt(x, 10));
	if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) return false;

	// Length check above guarantees these four indices are defined.
	const a = parts[0]!;
	const b = parts[1]!;

	if (a === 0) return true; // 0.0.0.0/8
	if (a === 10) return true; // 10.0.0.0/8
	if (a === 127) return true; // 127.0.0.0/8 — loopback
	if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 — shared address space
	if (a === 169 && b === 254) return true; // 169.254.0.0/16 — link-local / AWS metadata
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
	if (a === 192 && b === 168) return true; // 192.168.0.0/16
	if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24 — IETF protocol
	if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 — benchmarking
	if (a >= 240) return true; // 240.0.0.0/4 — reserved (incl. 255.255.255.255 limited broadcast)

	return false;
}

export class SsrfError extends Error {
	readonly code:
		| 'PRIVATE_IP'
		| 'DISALLOWED_SCHEME'
		| 'DISALLOWED_HOST'
		| 'CREDENTIALS_NOT_ALLOWED'
		| 'DNS_FAILED'
		| 'INVALID_URL';

	constructor(code: SsrfError['code'], message: string) {
		super(message);
		this.name = 'SsrfError';
		this.code = code;
	}
}

/**
 * Subsystem-specific knobs for `assertSafeOutboundUrl`.
 *
 * The defaults are restrictive (HTTPS-required, cloud-metadata blocked,
 * private IPs blocked) — opt out only if you have a specific reason and
 * document it at the call-site.
 */
export interface SafeOutboundUrlOptions {
	/**
	 * If true (default), reject any non-https URL. In `NODE_ENV=development`
	 * the gate relaxes to also allow http to support local fixture servers.
	 */
	requireHttps?: boolean;
	/**
	 * Hostnames to block in addition to the cloud-metadata default set.
	 * Each entry is matched as an exact lowercase hostname OR — when prefixed
	 * with `.` — a suffix match. Examples: `'localhost'`, `'.internal'`.
	 */
	extraBlockedHosts?: readonly string[];
	/**
	 * If true (default), reject URLs containing user:pass@host. Embedded
	 * credentials in outbound requests are almost always a mistake or a
	 * targeted SSRF attack.
	 */
	denyCredentials?: boolean;
	/**
	 * If true, skip the DNS resolve step. Only set this in synchronous
	 * pre-write paths where you accept the residual DNS-rebinding risk;
	 * the actual outbound fetch should still validate (async) before sending.
	 */
	skipDnsCheck?: boolean;
	/**
	 * If true, allow private/reserved/loopback IPs (RFC-1918, 127.0.0.0/8, …).
	 * Default `false`. Cloud-metadata hosts stay blocked regardless. This is an
	 * EXPLICIT escape hatch for trusted local-network integrations (e.g. a
	 * self-hosted Ollama on `localhost`) and must NEVER be enabled for a target
	 * whose host/URL is attacker-controlled with a public-looking name.
	 */
	allowPrivateIp?: boolean;
}

/**
 * Generic outbound-URL validator. Returns the parsed `URL` on success;
 * throws `SsrfError` on any violation. Used directly by all named subsystem
 * validators (`validateWebhookUrl`, `validateUnfurlUrl`) so the team only
 * has one private-IP list and one DNS-resolution policy to audit.
 *
 * Checks performed in order:
 *  1. URL is parseable.
 *  2. Scheme matches policy (`requireHttps`, with dev opt-out for http).
 *  3. No embedded credentials (when `denyCredentials`).
 *  4. Hostname is not in the cloud-metadata block-list (always) or the
 *     subsystem-specific extra block-list.
 *  5. If the hostname is a literal IP, it is not private/reserved.
 *  6. Otherwise DNS-resolve the hostname; every resolved A/AAAA address
 *     must be public (best-effort TOCTOU mitigation, see file header).
 */
export async function assertSafeOutboundUrl(
	rawUrl: string,
	options: SafeOutboundUrlOptions = {}
): Promise<URL> {
	const requireHttps = options.requireHttps ?? true;
	const denyCredentials = options.denyCredentials ?? true;

	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new SsrfError('INVALID_URL', `Invalid URL: ${rawUrl}`);
	}

	if (requireHttps && parsed.protocol !== 'https:') {
		const allowDevHttp = config.nodeEnv === 'development' && parsed.protocol === 'http:';
		if (!allowDevHttp) {
			throw new SsrfError('DISALLOWED_SCHEME', 'URL must use HTTPS');
		}
	}

	if (denyCredentials && (parsed.username || parsed.password)) {
		throw new SsrfError(
			'CREDENTIALS_NOT_ALLOWED',
			'URLs with embedded user:pass credentials are not permitted'
		);
	}

	const host = parsed.hostname.toLowerCase();

	const blocked = [...CLOUD_METADATA_HOSTS, ...(options.extraBlockedHosts ?? [])];
	for (const pattern of blocked) {
		const lower = pattern.toLowerCase();
		if (lower.startsWith('.')) {
			if (host.endsWith(lower) || host === lower.slice(1)) {
				throw new SsrfError('DISALLOWED_HOST', `Hostname "${host}" is blocked`);
			}
		} else if (host === lower || host.endsWith(`.${lower}`)) {
			throw new SsrfError('DISALLOWED_HOST', `Hostname "${host}" is blocked`);
		}
	}

	if (!options.allowPrivateIp && isPrivateIp(host)) {
		throw new SsrfError('PRIVATE_IP', `URL resolves to a private address: ${host}`);
	}

	if (
		!options.skipDnsCheck &&
		!options.allowPrivateIp &&
		!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) &&
		!host.includes(':')
	) {
		try {
			const result = await lookup(host, { all: true });
			for (const { address } of result) {
				if (isPrivateIp(address)) {
					throw new SsrfError(
						'PRIVATE_IP',
						`Hostname "${host}" resolves to private IP: ${address}`
					);
				}
			}
		} catch (err) {
			if (err instanceof SsrfError) throw err;
			throw new SsrfError(
				'DNS_FAILED',
				`DNS resolution failed for "${host}": ${String(err)}`
			);
		}
	}

	return parsed;
}

/**
 * Validates a webhook URL for safe outbound delivery.
 *
 * Thin wrapper over `assertSafeOutboundUrl` with the standard policy:
 *   - HTTPS required (dev opt-out for local fixture servers)
 *   - No embedded credentials
 *   - Cloud-metadata hosts blocked
 *   - Private/reserved IPs blocked (static + DNS-resolved)
 *
 * Throws `SsrfError` on any violation.
 *
 * Note (F-04-011 follow-up): this validator is used as an EARLY UX gate
 * at save-time so callers see invalid URLs immediately. It does NOT
 * protect the delivery itself against DNS-rebinding TOCTOU — that is
 * `safeOutboundFetch`'s job at request-time via connect-time IP-pinning.
 * Never pair this with a bare `fetch()`. Use `safeOutboundFetch` for the
 * actual outbound HTTP call.
 */
export async function validateWebhookUrl(rawUrl: string): Promise<void> {
	await assertSafeOutboundUrl(rawUrl, {
		requireHttps: true,
		denyCredentials: true,
	});
}

/**
 * Validates a URL for the link-preview (unfurl) subsystem. Same baseline as
 * `validateWebhookUrl` plus an additional block on `localhost` /
 * `*.localhost` / `*.internal` hostnames — these resolve via the OS hosts
 * file rather than public DNS in many environments and would otherwise
 * slip past the resolve-and-check guard.
 *
 * Returns the parsed URL on success so callers can use `.href` /
 * `.hostname` without re-parsing.
 */
export async function validateUnfurlUrl(rawUrl: string): Promise<URL> {
	return assertSafeOutboundUrl(rawUrl, {
		requireHttps: true,
		denyCredentials: true,
		extraBlockedHosts: UNFURL_EXTRA_BLOCKED_HOSTS,
	});
}
