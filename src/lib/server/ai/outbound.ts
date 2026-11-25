/**
 * SSRF-safe outbound fetch for AI/image provider requests (M-3).
 *
 * Provider classes used to call bare `fetch()` against a (frequently
 * user-configurable) `baseUrl`. The base URL was validated at config-save time,
 * but the runtime call was not — a TOCTOU DNS-rebinding window through which the
 * tenant's provider API key could be exfiltrated to an internal host or cloud
 * metadata endpoint. This helper routes every provider request through
 * `safeOutboundFetch`, which DNS-resolves and pins the connection to a validated
 * public IP, closing that window. The project's SSRF module mandates exactly
 * this pattern ("Never pair the validator with a bare `fetch()`").
 */
import { safeOutboundFetch } from '#lib/server/utils/safe-outbound-fetch.ts';
import { SsrfError } from '#lib/server/utils/ssrf.ts';

/** Absolute cap for a streaming chat generation (not idle-based). */
export const AI_STREAM_TIMEOUT_MS = 10 * 60_000;
/** Default cap for a single non-streaming provider request. */
export const AI_REQUEST_TIMEOUT_MS = 120_000;

export interface AiFetchOptions {
	/**
	 * Trusted local-network integration (self-hosted Ollama). Allows
	 * loopback/LAN IPs and plain http. NEVER set this for a provider whose host
	 * is a public-looking, attacker-controllable name (openai/openrouter/custom/
	 * replicate) — those must stay strictly SSRF-gated.
	 */
	allowLocalNetwork?: boolean;
	/** Per-request timeout. Streaming chat passes {@link AI_STREAM_TIMEOUT_MS}. */
	timeoutMs?: number;
	/** Caller cancellation signal (client disconnect, overall generation cap). */
	signal?: AbortSignal;
}

/**
 * Performs an SSRF-safe provider request and returns the `Response` (body
 * stream intact for SSE streaming). Translates `SsrfError` into a generic,
 * non-leaky message so blocked internal targets are not enumerable via errors.
 */
export async function aiProviderFetch(
	url: string,
	init: Omit<RequestInit, 'signal' | 'redirect'>,
	opts: AiFetchOptions = {}
): Promise<Response> {
	try {
		const { response } = await safeOutboundFetch(url, {
			requireHttps: !opts.allowLocalNetwork,
			allowPrivateIp: opts.allowLocalNetwork === true,
			redirect: 'error',
			timeoutMs: opts.timeoutMs ?? AI_REQUEST_TIMEOUT_MS,
			init: { ...init, signal: opts.signal },
		});
		return response;
	} catch (err) {
		if (err instanceof SsrfError) {
			throw new Error(
				`Outbound request to a disallowed address was blocked (${err.code}). ` +
					`This provider must use a public HTTPS endpoint.`
			);
		}
		throw err;
	}
}
