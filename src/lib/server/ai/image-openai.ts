/**
 * OpenAI gpt-image image generation provider.
 *
 * Uses the standard /v1/images/generations endpoint. GPT Image models
 * (gpt-image-1, gpt-image-2, etc.) always return base64 — `response_format`
 * is NOT supported by these models (only by dall-e-2 / dall-e-3) and sending
 * it causes a 400 "Unknown parameter" error.
 *
 * Supported sizes (GPT Image): 1024×1024 | 1536×1024 | 1024×1536  (+ arbitrary
 * w×h multiples of 16 for gpt-image-2). We stick to the three canonical sizes
 * for predictable mapping from our aspect-ratio enum.
 *
 * Quality values for GPT Image: low | medium | high | auto.
 * (Note: 'standard' is for dall-e — sending it to gpt-image yields a 400.)
 */

import type { ImageProvider, ImageGenerationOptions, ImageGenerationResult } from './image-types';
import { logger } from '../logger';
import { mapImageProviderError } from './image-errors';
import { aiProviderFetch } from './outbound';

const DEFAULT_BASE = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-image-2';

/**
 * Maps our normalized aspect ratios to the nearest GPT Image supported size.
 * Landscape ratios (16:9, 4:3) → 1536×1024
 * Portrait ratios  (9:16, 3:4) → 1024×1536
 * Square (1:1)                 → 1024×1024
 */
const ASPECT_TO_SIZE: Record<string, string> = {
	'1:1': '1024x1024',
	'16:9': '1536x1024',
	'4:3': '1536x1024',
	'3:4': '1024x1536',
	'9:16': '1024x1536',
};

/**
 * Maps our two-tier UX (standard / high) to the GPT Image quality enum.
 * 'standard' UX → 'medium' API value (good balance of quality vs. cost).
 * 'high'     UX → 'high'   API value.
 */
const QUALITY_TO_GPT_IMAGE: Record<string, string> = {
	standard: 'medium',
	high: 'high',
};

export class OpenAIImageProvider implements ImageProvider {
	private baseUrl: string;
	private model: string;
	private apiKey: string;

	constructor(opts: { apiKey: string; baseUrl?: string | null; model?: string | null }) {
		this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE).replace(/\/$/, '');
		this.model = opts.model ?? DEFAULT_MODEL;
		this.apiKey = opts.apiKey;
	}

	async generate(options: ImageGenerationOptions): Promise<ImageGenerationResult> {
		const { prompt, aspectRatio = '1:1', quality = 'standard', signal } = options;
		const size = ASPECT_TO_SIZE[aspectRatio] ?? '1024x1024';
		const apiQuality = QUALITY_TO_GPT_IMAGE[quality] ?? 'medium';

		// Combine caller signal with a hard 2-min timeout.
		// AbortSignal.any fires when either source aborts (Node 20+).
		const timeoutSignal = AbortSignal.timeout(120_000);
		const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

		const res = await aiProviderFetch(
			`${this.baseUrl}/images/generations`,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${this.apiKey}`,
				},
				body: JSON.stringify({
					model: this.model,
					prompt,
					size,
					quality: apiQuality,
					n: 1,
				}),
			},
			{ timeoutMs: 120_000, signal: combinedSignal }
		);

		if (!res.ok) {
			const body = await res.text().catch(() => '');
			logger.error('OpenAI image generation failed', {
				status: res.status,
				body: body.slice(0, 300),
				model: this.model,
			});
			// 400 needs body-parsing for the verbatim OpenAI message — done
			// here so the helper stays body-agnostic.
			let badRequestDetail = 'Bad request';
			if (res.status === 400) {
				try {
					const parsed = JSON.parse(body) as { error?: { message?: string } };
					badRequestDetail = parsed.error?.message ?? body.slice(0, 200);
				} catch {
					badRequestDetail = body.slice(0, 200);
				}
			}
			throw mapImageProviderError(res.status, 'OpenAI', {
				400: `OpenAI rejected the request: ${badRequestDetail}`,
				403: 'OpenAI account is not authorised for image generation.',
			});
		}

		const json = (await res.json()) as {
			data?: Array<{ b64_json?: string; revised_prompt?: string }>;
		};
		const item = json.data?.[0];
		if (!item?.b64_json) {
			throw new Error('OpenAI returned no image data.');
		}

		return {
			b64: item.b64_json,
			mimeType: 'image/png',
			revisedPrompt: item.revised_prompt,
		};
	}
}
