/**
 * Anthropic Claude streaming provider (native Messages API).
 */
import type { AIProvider, ChatMessage, StreamOptions, StreamResult, StopReason } from './types';
import { logger } from '../logger';
import { aiProviderFetch, AI_STREAM_TIMEOUT_MS } from './outbound';

const ANTHROPIC_BASE = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';

/**
 * Maps Anthropic's `stop_reason` to our normalized {@link StopReason}.
 * Reference: https://docs.anthropic.com/en/api/messages-streaming#delta-types
 */
function mapAnthropicStopReason(reason: string | null | undefined): StopReason {
	if (!reason || reason === 'end_turn' || reason === 'stop_sequence') return 'stop';
	if (reason === 'max_tokens') return 'length';
	return 'other';
}

export class AnthropicProvider implements AIProvider {
	constructor(private opts: { model: string; apiKey: string }) {}

	async *stream(
		messages: ChatMessage[],
		options: StreamOptions = {}
	): AsyncGenerator<string, StreamResult, void> {
		const { maxTokens = 16384, temperature = 0.7, signal } = options;

		// Anthropic separates system messages from the conversation
		const systemMsg = messages.find((m) => m.role === 'system')?.content ?? '';
		const conversation = messages
			.filter((m) => m.role !== 'system')
			.map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

		const body: Record<string, unknown> = {
			model: this.opts.model,
			messages: conversation,
			max_tokens: maxTokens,
			temperature,
			stream: true,
		};
		if (systemMsg) body.system = systemMsg;

		const res = await aiProviderFetch(
			`${ANTHROPIC_BASE}/messages`,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-api-key': this.opts.apiKey,
					'anthropic-version': ANTHROPIC_VERSION,
				},
				body: JSON.stringify(body),
			},
			{ timeoutMs: AI_STREAM_TIMEOUT_MS, signal }
		);

		if (!res.ok) {
			const text = await res.text().catch(() => '');
			throw new Error(`Anthropic error ${res.status}: ${text.slice(0, 200)}`);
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
							type: string;
							delta?: { type: string; text?: string; stop_reason?: string | null };
							message?: { stop_reason?: string | null };
						};
						if (
							parsed.type === 'content_block_delta' &&
							parsed.delta?.type === 'text_delta' &&
							parsed.delta.text
						) {
							yield parsed.delta.text;
						} else if (parsed.type === 'message_delta' && parsed.delta?.stop_reason) {
							stopReason = mapAnthropicStopReason(parsed.delta.stop_reason);
						} else if (parsed.type === 'message_stop' && parsed.message?.stop_reason) {
							stopReason = mapAnthropicStopReason(parsed.message.stop_reason);
						}
					} catch {
						// skip malformed
					}
				}
			}
		} finally {
			reader.releaseLock();
		}

		return { stopReason };
	}
}

export async function testAnthropicConnection(opts: {
	model: string;
	apiKey: string;
}): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
	const start = Date.now();
	try {
		const res = await aiProviderFetch(
			`${ANTHROPIC_BASE}/messages`,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-api-key': opts.apiKey,
					'anthropic-version': ANTHROPIC_VERSION,
				},
				body: JSON.stringify({
					model: opts.model,
					messages: [{ role: 'user', content: 'Say "OK".' }],
					max_tokens: 5,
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
		logger.warn('Anthropic connection test failed', { error: err });
		return { ok: false, error: err instanceof Error ? err.message : 'Connection failed' };
	}
}
