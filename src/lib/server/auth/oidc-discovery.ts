import { z } from 'zod';
import { SsrfError } from '#lib/server/utils/ssrf.ts';
import { safeOutboundFetch } from '#lib/server/utils/safe-outbound-fetch.ts';
import {
	isSharedTenantIssuer,
	SHARED_TENANT_ISSUER_MESSAGE,
} from '#lib/server/utils/oidc-issuer.ts';

const discoverySchema = z.object({
	authorization_endpoint: z.string().url(),
	token_endpoint: z.string().url(),
	userinfo_endpoint: z.string().url().optional(),
});

export type OidcDiscoveryDocument = z.infer<typeof discoverySchema>;

/**
 * Per-issuer discovery cache.
 *
 * Closes F-01-017 (P2 Performance): pre-fix was a single-slot variable
 * which forced a re-fetch every time a different issuer was queried —
 * harmless today because Orimora wires a single `OIDC_ISSUER` env var,
 * but a foot-gun for multi-tenant or issuer-migration scenarios where
 * even a brief alternation would trigger 1 round-trip per request.
 *
 * `Map` capped at `MAX_CACHE_ENTRIES` with FIFO eviction; issuer URLs
 * are operator-controlled (never user-input), so this is not a DoS
 * vector — the cap exists purely so a long-running process with
 * misconfigured rotation cannot grow the map unboundedly.
 */
const cache = new Map<string, { doc: OidcDiscoveryDocument; cachedAt: number }>();
const CACHE_MS = 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 16;

/** Exposed for tests only — never call from production code. */
export function __resetOidcDiscoveryCacheForTests(): void {
	cache.clear();
}

function issuerBaseUrl(issuer: string): string {
	return issuer.trim().replace(/\/$/, '');
}

/**
 * Fetches the OIDC discovery document for an issuer (cached ~1h per issuer).
 *
 * Closes F-01-008 (P1) — SSRF on OIDC discovery:
 *   The OIDC issuer URL is operator-configured via OIDC_ISSUER env. Without
 *   validation, an operator (or anyone who can poison the env) could point
 *   it at internal services — `http://169.254.169.254` (AWS instance
 *   metadata), `http://metadata.google.internal`, RFC-1918 ranges, etc.
 *   The discovery document JSON would then potentially leak via the
 *   authorization-endpoint redirect, and the unfetched body would still
 *   trigger an outbound request that could exfiltrate data via DNS
 *   side-channels.
 *
 *   Fix: route the discovery URL through the central `assertSafeOutboundUrl`
 *   guard (same as webhooks / unfurl). This rejects private IPs, cloud
 *   metadata endpoints, link-local ranges, and non-HTTPS schemes (with
 *   the development HTTP exception preserved by the helper). Failures
 *   surface as a clear error rather than silently fetching.
 *
 *   We validate the FULL URL (including the well-known suffix) so a host
 *   that resolves differently for different paths (theoretical) cannot
 *   smuggle. The cost is one extra DNS resolve per uncached call — the
 *   discovery is cached for an hour anyway.
 */
export async function getOidcDiscovery(issuer: string): Promise<OidcDiscoveryDocument> {
	// Every OIDC sign-in, env or per-team, starts and ends here, so this is the
	// one place that keeps a shared Entra endpoint from ever being used.
	if (isSharedTenantIssuer(issuer)) throw new Error(SHARED_TENANT_ISSUER_MESSAGE);
	const base = issuerBaseUrl(issuer);
	const now = Date.now();
	const hit = cache.get(base);
	if (hit && now - hit.cachedAt < CACHE_MS) {
		return hit.doc;
	}

	const discoveryUrl = `${base}/.well-known/openid-configuration`;
	let res: Response;
	try {
		({ response: res } = await safeOutboundFetch(discoveryUrl, {
			requireHttps: true,
			denyCredentials: true,
			redirect: 'error',
		}));
	} catch (err) {
		if (err instanceof SsrfError) {
			throw new Error(`OIDC issuer URL rejected by SSRF guard: ${err.code}`);
		}
		throw err;
	}
	if (!res.ok) {
		throw new Error(`OIDC discovery failed: HTTP ${res.status}`);
	}
	const json: unknown = await res.json();
	const parsed = discoverySchema.safeParse(json);
	if (!parsed.success) {
		throw new Error('Invalid OIDC discovery document');
	}
	// FIFO eviction once we hit the cap. `Map` preserves insertion order, so
	// `.keys().next().value` is the oldest entry.
	if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(base)) {
		const oldest = cache.keys().next().value;
		if (oldest) cache.delete(oldest);
	}
	cache.set(base, { doc: parsed.data, cachedAt: now });
	return parsed.data;
}
