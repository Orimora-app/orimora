/**
 * Google Gemini streaming provider (native generateContent API).
 */
import type { AIProvider, ChatMessage, StreamOptions, StreamResult, StopReason } from './types';
import { logger } from '../logger';
import { aiProviderFetch, AI_STREAM_TIMEOUT_MS } from './outbound';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Maps Gemini's `finishReason` to our normalized {@link StopReason}.
 * Reference: https://ai.google.dev/api/generate-content#FinishReason
 */
function mapGeminiFinishReason(reason: string | null | undefined): StopReason {
	if (!reason || reason === 'STOP' || reason === 'FINISH_REASON_UNSPECIFIED') return 'stop';
	if (reason === 'MAX_TOKENS') return 'length';
	return 'other';
}

export class GoogleProvider implements AIProvider {
	constructor(private opts: { model: string; apiKey: string }) {}

	async *stream(
		messages: ChatMessage[],
		options: StreamOptions = {}
	): AsyncGenerator<string, StreamResult, void> {
		const { maxTokens = 16384, temperature = 0.7, signal } = options;

		const systemMsg = messages.find((m) => m.role === 'system')?.content;
		const conversation = messages.filter((m) => m.role !== 'system');

		// Gemini requires alternating user/model turns
		const contents = conversation.map((m) => ({
			role: m.role === 'assistant' ? 'model' : 'user',
			parts: [{ text: m.content }],
		}));

		const body: Record<string, unknown> = {
			contents,
			generationConfig: { maxOutputTokens: maxTokens, temperature },
		};
		if (systemMsg) {
			body.systemInstruction = { parts: [{ text: systemMsg }] };
		}

		// F-08-003: API key in `x-goog-api-key` header instead of `?key=` query
		// parameter. Query-param keys leak into reverse-proxy access logs, APM
		// traces, and any intermediate logging surface. Header is the
		// documented secure path per Google's official Gemini API docs.
		const url = `${GEMINI_BASE}/models/${this.opts.model}:streamGenerateContent?alt=sse`;

		const res = await aiProviderFetch(
			url,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-goog-api-key': this.opts.apiKey,
				},
				body: JSON.stringify(body),
			},
			{ timeoutMs: AI_STREAM_TIMEOUT_MS, signal }
		);

		if (!res.ok) {
			const text = await res.text().catch(() => '');
			throw new Error(`Google AI error ${res.status}: ${text.slice(0, 200)}`);
		}

		const reader = res.body?.getReader();
		if (!reader) throw new Error('No response body');
		const decoder = new TextDecoder();
		let buffer = '';
		let stopReason: StopReason = 'stop';

		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;

				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split('\n');
				buffer = lines.pop() ?? '';

				for (const line of lines) {
					const trimmed = line.trim();
					if (!trimmed.startsWith('data:')) continue;
					const data = trimmed.slice(5).trim();

					try {
						const parsed = JSON.parse(data) as {
							candidates?: Array<{
								content?: { parts?: Array<{ text?: string }> };
								finishReason?: string | null;
							}>;
						};
						const candidate = parsed.candidates?.[0];
						const text = candidate?.content?.parts?.[0]?.text;
						if (text) yield text;
						if (candidate?.finishReason) {
							stopReason = mapGeminiFinishReason(candidate.finishReason);
						}
					} catch {
						// skip
					}
				}
			}
		} finally {
			reader.releaseLock();
		}

		return { stopReason };
	}
}

export async function testGoogleConnection(opts: {
	model: string;
	apiKey: string;
}): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
	const start = Date.now();
	try {
		const url = `${GEMINI_BASE}/models/${opts.model}:generateContent`;
		const res = await aiProviderFetch(
			url,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-goog-api-key': opts.apiKey,
				},
				body: JSON.stringify({
					contents: [{ role: 'user', parts: [{ text: 'Say "OK".' }] }],
					generationConfig: { maxOutputTokens: 5 },
				}),
			},
			{ timeoutMs: 10_000 }
		);
		if (!res.ok) {
			const body = await res.text().catch(() => '');
			return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 120)}` };
		}
		return { ok: true, latencyMs: Date.now() - start };
	} catch (err) {
		logger.warn('Google AI connection test failed', { error: err });
		return { ok: false, error: err instanceof Error ? err.message : 'Connection failed' };
	}
}
