/**
 * OpenAI-compatible streaming provider.
 * Works for: OpenAI, OpenRouter, Ollama, Custom OpenAI-compatible endpoints.
 */
import type { AIProvider, ChatMessage, StreamOptions, StreamResult, StopReason } from './types';
import { logger } from '../logger';
import { aiProviderFetch, AI_STREAM_TIMEOUT_MS } from './outbound';

const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1';

/**
 * Maps OpenAI's `finish_reason` to our normalized {@link StopReason}.
 * - `stop`, null/undefined → 'stop'
 * - `length` → 'length' (max_tokens truncation)
 * - `content_filter`, `tool_calls`, `function_call` → 'other'
 */
function mapOpenAIFinishReason(reason: string | null | undefined): StopReason {
	if (!reason || reason === 'stop') return 'stop';
	if (reason === 'length') return 'length';
	return 'other';
}

export class OpenAICompatProvider implements AIProvider {
	private baseUrl: string;
	private model: string;
	private apiKey: string;
	/** Ollama / self-hosted: allow loopback/LAN + http (see {@link aiProviderFetch}). */
	private allowLocalNetwork: boolean;

	constructor(opts: {
		baseUrl?: string | null;
		model: string;
		apiKey: string;
		allowLocalNetwork?: boolean;
	}) {
		this.baseUrl = (opts.baseUrl ?? DEFAULT_OPENAI_BASE).replace(/\/$/, '');
		this.model = opts.model;
		this.apiKey = opts.apiKey;
		this.allowLocalNetwork = opts.allowLocalNetwork ?? false;
	}

	async *stream(
		messages: ChatMessage[],
		options: StreamOptions = {}
	): AsyncGenerator<string, StreamResult, void> {
		const { maxTokens = 16384, temperature = 0.7, signal } = options;

		const res = await aiProviderFetch(
			`${this.baseUrl}/chat/completions`,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${this.apiKey}`,
				},
				body: JSON.stringify({
					model: this.model,
					messages,
					stream: true,
					max_tokens: maxTokens,
					temperature,
				}),
			},
			{ allowLocalNetwork: this.allowLocalNetwork, timeoutMs: AI_STREAM_TIMEOUT_MS, signal }
		);

		if (!res.ok) {
			const body = await res.text().catch(() => '');
			throw new Error(`Provider error ${res.status}: ${body.slice(0, 200)}`);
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
					if (data === '[DONE]') return { stopReason };

					try {
						const parsed = JSON.parse(data) as {
							choices?: Array<{
								delta?: { content?: string };
								finish_reason?: string | null;
							}>;
						};
						const choice = parsed.choices?.[0];
						const delta = choice?.delta?.content;
						if (delta) yield delta;
						if (choice?.finish_reason) {
							stopReason = mapOpenAIFinishReason(choice.finish_reason);
						}
					} catch {
						// Malformed SSE line – skip
					}
				}
			}
		} finally {
			reader.releaseLock();
		}

		return { stopReason };
	}
}

/**
 * Non-streaming test call – returns a short completion to verify connectivity.
 */
export async function testOpenAICompatConnection(opts: {
	baseUrl?: string | null;
	model: string;
	apiKey: string;
	allowLocalNetwork?: boolean;
}): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
	const baseUrl = (opts.baseUrl ?? DEFAULT_OPENAI_BASE).replace(/\/$/, '');
	const start = Date.now();
	try {
		const res = await aiProviderFetch(
			`${baseUrl}/chat/completions`,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${opts.apiKey}`,
				},
				body: JSON.stringify({
					model: opts.model,
					messages: [{ role: 'user', content: 'Say "OK" and nothing else.' }],
					max_tokens: 5,
					stream: false,
				}),
			},
			{ allowLocalNetwork: opts.allowLocalNetwork, timeoutMs: 10_000 }
		);
		if (!res.ok) {
			const body = await res.text().catch(() => '');
			return { ok: false, error: `HTTP ${res.status}: ${body.slice(0, 120)}` };
		}
		return { ok: true, latencyMs: Date.now() - start };
	} catch (err) {
		logger.warn('LLM connection test failed', { error: err });
		return { ok: false, error: err instanceof Error ? err.message : 'Connection failed' };
	}
}
