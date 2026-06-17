export interface ChatMessage {
	role: 'system' | 'user' | 'assistant';
	content: string;
}

export interface StreamOptions {
	/** Maximum tokens to generate. Provider-specific defaults apply when undefined. */
	maxTokens?: number;
	/** Temperature 0–2. Defaults to 0.7. */
	temperature?: number;
	/** AbortSignal for cancellation. */
	signal?: AbortSignal;
}

/**
 * Why the model stopped producing tokens. Normalized across providers:
 * - `stop`: model finished naturally (end of turn / stop sequence).
 * - `length`: hit the token cap → response is truncated.
 * - `error`: provider reported a failure mid-stream (we still flush partial).
 * - `other`: anything else (safety, content filter, tool use, …).
 */
export type StopReason = 'stop' | 'length' | 'error' | 'other';

export interface StreamResult {
	stopReason: StopReason;
}

/**
 * Common interface for all LLM providers.
 *
 * The generator yields incremental text deltas as they stream in. The final
 * `return` value carries the normalized stop reason — consumers can use it to
 * surface a "truncated" hint to the user when `length` is hit.
 *
 * Important: `for await` does NOT expose the generator return value. Consumers
 * must drive the iterator manually with `iter.next()`.
 */
export interface AIProvider {
	stream(
		messages: ChatMessage[],
		options?: StreamOptions
	): AsyncGenerator<string, StreamResult, void>;
}

export interface ProviderConfig {
	provider: string;
	model: string;
	apiKey?: string;
	baseUrl?: string;
}
