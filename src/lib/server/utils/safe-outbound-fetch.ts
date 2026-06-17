/**
 * Safe outbound HTTP wrapper for SvelteKit server code.
 *
 * Strang 2 Phase 2 (F-04-006 + F-03-005): replaces ad-hoc
 * `validate-then-fetch` patterns sprinkled across webhooks, publishing-
 * webhooks, url-unfurl, OIDC discovery, and AI image downloads with a
 * single helper that:
 *
 *   1. Validates the URL via `assertSafeOutboundUrl` (DNS-resolve every
 *      A/AAAA record + reject private/cloud-metadata addresses).
 *   2. Pins the TCP connection to one of the validated IPs by injecting
 *      a custom `lookup` into a per-request undici `Agent`. This closes
 *      the DNS-rebinding TOCTOU window — without pinning, an attacker-
 *      controlled DNS server can return a public IP to the validation
 *      step and an internal IP to the actual TCP connect ~50 ms later.
 *   3. Defaults to `redirect: 'error'` (no automatic redirect-following)
 *      so multi-hop attacks must re-enter this helper per hop.
 *   4. Caps timeout at 10 s by default.
 *
 * IPv6/IPv4 selection follows the platform default (whichever family
 * resolved first); the SNI hostname is preserved so TLS certificate
 * verification still works against the hostname, not the IP.
 *
 * Per-request Agent disposal: undici Agents pool connections, so we
 * close each one after the call to avoid leaking sockets across hosts.
 * Multiple concurrent calls to the same host therefore each pay a TCP
 * + TLS round-trip — acceptable for the outbound surface of this app
 * (webhooks, unfurl, OIDC, AI downloads), which is low-volume per host.
 */
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import type { LookupAddress, LookupOneOptions } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { lookup } from 'node:dns/promises';
import { assertSafeOutboundUrl, isPrivateIp, SsrfError, type SafeOutboundUrlOptions } from './ssrf';

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Subset of `RequestInit` the helper accepts. We rebuild `redirect`
 * and `signal` ourselves; everything else (method, headers, body) is
 * passed through.
 */
type SafeFetchInit = Omit<RequestInit, 'redirect' | 'signal'> & {
	signal?: AbortSignal;
};

export interface SafeOutboundFetchOptions extends SafeOutboundUrlOptions {
	/** Default 10000 ms. Set lower for Unfurl, higher for slow webhook receivers. */
	timeoutMs?: number;
	/**
	 * Default `'error'` — any 3xx response throws. Set `'manual'` if the
	 * caller wants to inspect Location and re-enter the helper per hop
	 * (the only safe way to follow redirects across origins).
	 */
	redirect?: 'error' | 'manual';
	/** Pass-through fetch init (method, headers, body, signal). */
	init?: SafeFetchInit;
}

export interface SafeOutboundFetchResult {
	response: Response;
	/** Validated parsed URL the request was actually sent to. */
	validatedUrl: URL;
	/** Resolved IPs of the host (post-DNS-lookup). One of these was used for connect. */
	resolvedIps: readonly string[];
}

/**
 * Performs a safe outbound HTTP request with SSRF + DNS-rebinding protection.
 *
 * Throws `SsrfError` if the URL or its resolved IPs violate policy.
 * Bubbles network/abort errors from the underlying fetch otherwise.
 */
export async function safeOutboundFetch(
	rawUrl: string,
	options: SafeOutboundFetchOptions = {}
): Promise<SafeOutboundFetchResult> {
	const { url, resolvedIps } = await resolveAndValidate(rawUrl, options);

	const agent = createPinnedAgent(resolvedIps);

	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const externalSignal = options.init?.signal;
	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	const signal = externalSignal
		? AbortSignal.any([externalSignal, timeoutSignal])
		: timeoutSignal;

	try {
		const init = options.init ?? {};
		// `body: null` is allowed by the global RequestInit but rejected by
		// undici's stricter typing. Normalize to undefined for the spread.
		const body = init.body === null ? undefined : (init.body as UndiciRequestInit['body']);
		const response = await undiciFetch(url.href, {
			...init,
			body,
			signal,
			redirect: options.redirect ?? 'error',
			dispatcher: agent,
		});

		// Re-cast to the global `Response` type so callers get the standard
		// `.text()`, `.json()`, `.arrayBuffer()` surface. Undici's Response is
		// structurally identical to the WHATWG one but typed independently.
		return {
			response: response as unknown as Response,
			validatedUrl: url,
			resolvedIps,
		};
	} finally {
		// Fire-and-forget: agent close releases pooled sockets. We don't await
		// because the caller already has the response stream, which keeps its
		// own socket alive until the body is consumed/cancelled.
		void agent.close().catch(() => {
			/* swallow agent-close errors — request itself already returned */
		});
	}
}

/**
 * Validates `rawUrl` and resolves the host. Returns the parsed URL plus the
 * full set of resolved IPs that the connect step is allowed to reach.
 *
 * For IP-literal hosts the resolve step is skipped (already validated by
 * `assertSafeOutboundUrl`).
 */
async function resolveAndValidate(
	rawUrl: string,
	options: SafeOutboundUrlOptions
): Promise<{ url: URL; resolvedIps: readonly string[] }> {
	const url = await assertSafeOutboundUrl(rawUrl, options);

	const host = url.hostname.toLowerCase();
	const isV4Literal = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
	const isV6Literal = host.includes(':');

	if (isV4Literal || isV6Literal) {
		return { url, resolvedIps: [host.replace(/^\[|\]$/g, '')] };
	}

	let resolved: readonly LookupAddress[];
	try {
		resolved = await lookup(host, { all: true });
	} catch (err) {
		throw new SsrfError('DNS_FAILED', `DNS resolution failed for "${host}": ${String(err)}`);
	}

	if (resolved.length === 0) {
		throw new SsrfError('DNS_FAILED', `No A/AAAA records resolved for "${host}"`);
	}

	const ips: string[] = [];
	for (const { address } of resolved) {
		// Defense-in-depth: `assertSafeOutboundUrl` already rejected if any
		// resolved address was private. We re-check because between the two
		// `lookup` calls (one inside the validator, one here) the resolver
		// could in theory return different results — paranoid but cheap.
		// Skipped when `allowPrivateIp` is set (trusted local-network targets,
		// e.g. a self-hosted Ollama on localhost — see SafeOutboundUrlOptions).
		if (!options.allowPrivateIp && isPrivateIp(address)) {
			throw new SsrfError(
				'PRIVATE_IP',
				`Hostname "${host}" resolves to private IP: ${address}`
			);
		}
		ips.push(address);
	}

	return { url, resolvedIps: ips };
}

/**
 * Builds a per-request `Agent` whose `connect` step is restricted to the
 * pre-validated IP set. Without this, undici would re-resolve the hostname
 * at TCP-connect time, opening a TOCTOU window for DNS-rebinding attacks.
 *
 * The `lookup` callback signature matches `node:dns.lookup` with
 * `all: false` (single address). Undici uses it via Node's `net.connect`.
 */
/**
 * Picks an IP from the allowed set that matches the requested address family.
 * Falls back to the other family if the preferred one isn't in the set —
 * better to connect on the "wrong" family than to fail outright.
 */
function pickIpForFamily(
	allowedIps: readonly string[],
	family: number | undefined
): string | undefined {
	const v4 = allowedIps.find((ip) => !ip.includes(':'));
	const v6 = allowedIps.find((ip) => ip.includes(':'));
	return family === 6 ? (v6 ?? v4) : (v4 ?? v6);
}

function createPinnedAgent(allowedIps: readonly string[]): Agent {
	const pinnedLookup: LookupFunction = (hostname, options, callback) => {
		// `options.family` can be number OR 'IPv4' / 'IPv6' (as strings) when
		// undici asks for a specific family. Normalize to a numeric family.
		const opts = (options ?? {}) as LookupOneOptions & { all?: boolean };
		const rawFamily = opts.family;
		const family = typeof rawFamily === 'string' ? (rawFamily === 'IPv6' ? 6 : 4) : rawFamily;
		const pick = pickIpForFamily(allowedIps, family);
		if (!pick) {
			callback(
				Object.assign(new Error(`No allowed IP for ${hostname}`), {
					code: 'ENOTFOUND',
				}),
				'',
				0
			);
			return;
		}
		const pickFamily = pick.includes(':') ? 6 : 4;
		// Node's Happy-Eyeballs path (`autoSelectFamily`, default-on since Node 20+
		// and always on Node 24/26) connects via `lookupAndConnectMultiple`, which
		// calls `lookup` with `{ all: true }` and expects an ARRAY of
		// `{ address, family }`. Returning the single-address form there makes Node
		// read `addresses[0].address` as `undefined` → "Invalid IP address:
		// undefined", breaking every outbound request (AI, webhooks, …). We still
		// pin to exactly one validated IP in both branches. The cast is required
		// because `LookupFunction`'s callback is typed for the single-address form.
		if (opts.all) {
			(callback as unknown as (err: Error | null, addresses: LookupAddress[]) => void)(null, [
				{ address: pick, family: pickFamily },
			]);
		} else {
			callback(null, pick, pickFamily);
		}
	};

	return new Agent({
		connect: { lookup: pinnedLookup },
		// undici 8 enabled HTTP/2 by default. We keep H1 explicitly because
		// the outbound receivers we talk to (third-party webhook endpoints,
		// OIDC providers, AI image hosts, URL-unfurl targets) have no H2
		// test coverage on our side and an H1-only middlebox in front of
		// them would silently mis-negotiate. Re-enable selectively later
		// per-call if a specific outbound target is known to be H2-clean.
		allowH2: false,
	});
}
