/**
 * Replicate image generation provider — defaults to bytedance/seedream-4.
 *
 * Uses Replicate's Predictions API with the `Prefer: wait` header to keep the
 * call synchronous when possible (Replicate holds the connection open up to
 * 60 s). For longer generations we transparently poll the prediction URL.
 *
 * Replicate returns a temporary signed URL pointing at the generated image.
 * The caller (`/api/ai.images.generate`) must download and persist the image
 * via the attachments pipeline before the URL expires (~1 h).
 */

import type { ImageProvider, ImageGenerationOptions, ImageGenerationResult } from './image-types';
import { logger } from '../logger';
import { mapImageProviderError } from './image-errors';
import { aiProviderFetch } from './outbound';

const DEFAULT_BASE = 'https://api.replicate.com/v1';
const DEFAULT_MODEL = 'bytedance/seedream-4';

/**
 * Maps our normalized aspect ratios to Seedream-4's native option strings.
 * Seedream supports: '1:1' | '16:9' | '9:16' | '4:3' | '3:4' (plus 'match_input_image'
 * which is irrelevant for text-to-image).
 */
const ASPECT_TO_SEEDREAM: Record<string, string> = {
	'1:1': '1:1',
	'16:9': '16:9',
	'4:3': '4:3',
	'3:4': '3:4',
	'9:16': '9:16',
};

/** Seedream resolution tiers. We map our two-tier quality to 2K / 4K. */
const QUALITY_TO_SIZE: Record<string, string> = {
	standard: '2K',
	high: '4K',
};

interface ReplicatePredictionResponse {
	id: string;
	status: 'starting' | 'processing' | 'succeeded' | 'failed' | 'canceled';
	output?: string | string[] | null;
	error?: string | null;
	urls?: {
		get?: string;
		cancel?: string;
	};
}

export class ReplicateImageProvider implements ImageProvider {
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

		// Combine caller signal with a hard 5-min timeout (Seedream-4 at 4K can
		// take ~30 s; allowing a generous ceiling reduces false-positive timeouts).
		const timeoutSignal = AbortSignal.timeout(300_000);
		const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

		const ratio = ASPECT_TO_SEEDREAM[aspectRatio] ?? '1:1';
		const size = QUALITY_TO_SIZE[quality] ?? '2K';

		// Predictions endpoint accepts either a model slug ("owner/name") or a
		// version hash. We support both: if the configured model contains a colon
		// (e.g. "owner/name:abcdef…"), treat the right side as the version hash.
		const [modelSlug, versionHash] = this.model.split(':', 2);

		const url = versionHash
			? `${this.baseUrl}/predictions`
			: `${this.baseUrl}/models/${modelSlug}/predictions`;

		const requestBody: Record<string, unknown> = {
			input: {
				prompt,
				size,
				aspect_ratio: ratio,
				max_images: 1,
				sequential_image_generation: 'disabled',
			},
		};
		if (versionHash) {
			requestBody.version = versionHash;
		}

		const startRes = await aiProviderFetch(
			url,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${this.apiKey}`,
					// Tell Replicate to hold the connection until completion (max 60 s).
					// If it can't finish in time we get a 'processing' response and poll.
					Prefer: 'wait=60',
				},
				body: JSON.stringify(requestBody),
			},
			// `Prefer: wait=60` holds the connection up to 60 s — allow headroom.
			{ timeoutMs: 70_000, signal: combinedSignal }
		);

		if (!startRes.ok) {
			const body = await startRes.text().catch(() => '');
			logger.error('Replicate prediction failed to start', {
				status: startRes.status,
				body: body.slice(0, 300),
				model: this.model,
			});
			throw mapImageProviderError(startRes.status, 'Replicate', {
				402: 'Replicate account has insufficient credit.',
				422: 'Image prompt was rejected by Replicate. Try rephrasing your description.',
			});
		}

		let prediction = (await startRes.json()) as ReplicatePredictionResponse;

		// Poll if Prefer: wait timed out before completion.
		const POLL_INTERVAL_MS = 1500;
		const MAX_POLL_ATTEMPTS = 120; // 3 minutes worst-case after the initial 60 s wait
		let attempts = 0;
		while (
			(prediction.status === 'starting' || prediction.status === 'processing') &&
			attempts < MAX_POLL_ATTEMPTS
		) {
			if (combinedSignal.aborted) {
				// Best-effort cancel on the Replicate side to stop billing.
				if (prediction.urls?.cancel) {
					await aiProviderFetch(
						prediction.urls.cancel,
						{ method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}` } },
						{ timeoutMs: 10_000 }
					).catch(() => {});
				}
				throw new Error('Image generation cancelled.');
			}
			await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
			attempts++;
			const pollUrl = prediction.urls?.get ?? `${this.baseUrl}/predictions/${prediction.id}`;
			// `pollUrl` may be a URL returned by the provider response — validate it
			// (SSRF) on every hop, not just the configured base.
			const pollRes = await aiProviderFetch(
				pollUrl,
				{ headers: { Authorization: `Bearer ${this.apiKey}` } },
				{ timeoutMs: 15_000, signal: combinedSignal }
			);
			if (!pollRes.ok) {
				logger.error('Replicate prediction poll failed', {
					status: pollRes.status,
					predictionId: prediction.id,
				});
				throw new Error(`Image polling failed (HTTP ${pollRes.status})`);
			}
			prediction = (await pollRes.json()) as ReplicatePredictionResponse;
		}

		if (prediction.status === 'failed' || prediction.status === 'canceled') {
			logger.error('Replicate prediction terminated unsuccessfully', {
				status: prediction.status,
				error: prediction.error,
				predictionId: prediction.id,
			});
			throw new Error(prediction.error ?? `Image generation ${prediction.status}.`);
		}

		if (prediction.status !== 'succeeded') {
			throw new Error('Image generation timed out.');
		}

		const output = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
		if (typeof output !== 'string' || !output) {
			throw new Error('Replicate returned no image URL.');
		}

		return {
			url: output,
			mimeType: 'image/png',
		};
	}
}
