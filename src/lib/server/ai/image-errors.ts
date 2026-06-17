/**
 * Shared error mapper for image-generation providers.
 *
 * Closes F-08-010 (DRY violation between `image-openai.ts` and
 * `image-replicate.ts`). The two providers had near-identical status-code
 * switch ladders — both mapped 401 to "API key invalid" and 429 to "rate
 * limit", plus a few provider-specific codes (OpenAI 400/403, Replicate
 * 402/422). This helper extracts the shared ladder and lets each caller
 * pass an `extras` map for the provider-specific entries.
 *
 * Why not throw HttpError or a structured error class? These messages are
 * surfaced verbatim in the document editor toast, so they must be plain
 * user-facing strings. The callers throw `Error` directly today — keeping
 * the same wrapper here avoids a behavioural change.
 */
export function mapImageProviderError(
	status: number,
	providerName: string,
	extras?: Record<number, string>
): Error {
	if (extras && extras[status]) return new Error(extras[status]);
	if (status === 401) return new Error(`${providerName} API key is invalid or missing.`);
	if (status === 429) return new Error(`${providerName} rate limit reached. Try again shortly.`);
	return new Error(`Image generation failed (HTTP ${status})`);
}
