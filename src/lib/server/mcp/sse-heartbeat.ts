/**
 * SSE keep-alive heartbeat wrapper (F-08-006c).
 *
 * Wraps an SSE Response body with a periodic `:heartbeat\n\n` comment so
 * that idle Streamable-HTTP server-initiated channels are not closed by
 * intermediary reverse proxies before the next legitimate message
 * arrives. Real-world idle-timeout defaults observed in production:
 *
 *   - undici (Node.js fetch): headersTimeout 30s on reconnect
 *   - Cloudflare (free):    ~100s for streaming responses
 *   - Coolify / Traefik:    30-60s (route-dependent)
 *   - Vercel Edge / Lambda: 30s for streaming
 *
 * Without keep-alive, the proxy silently closes the GET/SSE long-poll,
 * the client (`mcp-remote`) interprets it as a transport failure and
 * issues a full reconnect (4 init requests). That reconnect-storm then
 * amplifies the F-08-006b rate-limit pressure. Heartbeat every 15s
 * keeps the TCP/HTTP stack busy enough that no idle-timeout fires while
 * remaining invisible at the protocol layer: SSE specifies that any
 * line starting with `:` is a comment and MUST be discarded by the
 * client.
 *
 * No-op for non-SSE responses — caller can pass any `Response` and the
 * wrapper only intervenes when `content-type` includes
 * `text/event-stream`. This keeps the integration point in the route
 * trivial (one wrap call) without polluting upstream conditionals.
 *
 * Resource hygiene: the interval is bound to the lifetime of the
 * original body. When the original stream closes/errors OR the consumer
 * cancels the wrapped stream, the timer is cleared and the upstream
 * reader is released. Tests pin all three teardown paths.
 */

const ENCODER = new TextEncoder();
const HEARTBEAT_BYTES = ENCODER.encode(':heartbeat\n\n');

const DEFAULT_INTERVAL_MS = 15_000;

export interface SseHeartbeatOptions {
	/**
	 * Heartbeat interval in milliseconds. Default 15s — balances proxy
	 * idle-timeouts (smallest observed: 30s, undici headersTimeout) with
	 * network traffic overhead (1 frame / 15s = 13 bytes/min/client).
	 */
	intervalMs?: number;
}

export function addSseHeartbeat(response: Response, options: SseHeartbeatOptions = {}): Response {
	const contentType = response.headers.get('content-type');
	if (!contentType?.toLowerCase().includes('text/event-stream')) {
		return response;
	}
	if (!response.body) {
		return response;
	}

	const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
	const originalBody = response.body;

	let timer: ReturnType<typeof setInterval> | undefined;
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	let cleanedUp = false;

	const cleanup = () => {
		if (cleanedUp) return;
		cleanedUp = true;
		if (timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	};

	const merged = new ReadableStream<Uint8Array>({
		start(controller) {
			reader = originalBody.getReader();

			timer = setInterval(() => {
				try {
					controller.enqueue(HEARTBEAT_BYTES);
				} catch {
					// Controller already closed (race with body completion or
					// consumer cancel). Stop firing — cleanup will follow.
					cleanup();
				}
			}, intervalMs);

			const pump = async (): Promise<void> => {
				if (!reader) return;
				try {
					while (true) {
						const { done, value } = await reader.read();
						if (done) {
							cleanup();
							controller.close();
							return;
						}
						controller.enqueue(value);
					}
				} catch (err) {
					cleanup();
					controller.error(err);
				}
			};

			void pump();
		},
		cancel(reason) {
			cleanup();
			reader?.cancel(reason).catch(() => {
				// Upstream cancellation may reject if already closed; swallow.
			});
		},
	});

	return new Response(merged, {
		status: response.status,
		statusText: response.statusText,
		headers: new Headers(response.headers),
	});
}
