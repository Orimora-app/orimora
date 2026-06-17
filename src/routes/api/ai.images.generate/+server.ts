import type { RequestHandler } from './$types';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, ok, fail } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import {
	getImageConfigForUse,
	getDefaultImageConfig,
	getFirstOpenAIConfig,
} from '$lib/server/services/llm-configs';
import { OpenAIImageProvider } from '$lib/server/ai/image-openai';
import { ReplicateImageProvider } from '$lib/server/ai/image-replicate';
import type { ImageProvider, ImageAspectRatio, ImageQuality } from '$lib/server/ai/image-types';
import { logger } from '$lib/server/logger';
import { checkRateLimit } from '$lib/server/rate-limit';
import { logAuditEvent } from '$lib/server/services/audit';
import { attachments, documents } from '$lib/server/db/schema';
import { firstRowOrThrow } from '$lib/server/db';
import { eq, and } from 'drizzle-orm';
import { writeFile, mkdir, unlink } from 'fs/promises';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { safeOutboundFetch } from '$lib/server/utils/safe-outbound-fetch';
import { SsrfError } from '$lib/server/utils/ssrf';

/**
 * 30 images per hour per user — generation is expensive but heavy users
 * (designers, content teams) easily hit a stricter cap during a single
 * brainstorming session.
 */
const IMAGE_RATE_LIMIT_MAX = 30;
const IMAGE_RATE_LIMIT_WINDOW_SEC = 3600;

/**
 * A3-L-16: hard ceiling on the generated-image download from the (provider-
 * controlled) result URL. Real model outputs are a few MB; 25 MiB leaves ample
 * headroom for high-res PNGs while bounding the memory a hostile/buggy provider
 * URL can force us to buffer.
 */
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

const UPLOADS_DIR = join(process.cwd(), 'uploads', 'attachments');

const schema = z.object({
	prompt: z.string().min(3).max(1000),
	aspectRatio: z.enum(['1:1', '16:9', '4:3', '3:4', '9:16']).default('1:1'),
	quality: z.enum(['standard', 'high']).default('standard'),
	/** Optionally attach the generated image to a specific document. */
	documentId: z.string().uuid().optional(),
	/**
	 * Use a specific image-kind config. Falls back to the team's default image
	 * config, then to a legacy OpenAI text-key (back-compat).
	 */
	configId: z.string().uuid().optional(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	const db = event.locals.db;

	// F-08-005: cost-control gate (image generation is the most expensive
	// AI call we make). Admins can revoke `ai.use` from a group to take
	// AI offline for that role; the per-user rate cap below stays as the
	// second line of defence.
	if (!can(capabilityUser, 'ai.use')) {
		throw error(403, 'AI is disabled for your role.');
	}

	// ── Rate limit ────────────────────────────────────────────────────────────
	// Cost-bound endpoint — fail-closed on Redis-down (F-03-012). Image
	// generation is the most expensive AI call we make; an unrate-limited
	// fail-open path during a Redis outage is a wallet-drain vector.
	const { allowed } = await checkRateLimit(`ai:image:${user.id}`, {
		max: IMAGE_RATE_LIMIT_MAX,
		window: IMAGE_RATE_LIMIT_WINDOW_SEC,
		failClosed: true,
	});
	if (!allowed) {
		// Use a stable code so the client can render a localised message
		// without scraping the english error string.
		throw error(429, {
			message: `Image rate limit exceeded. Max ${IMAGE_RATE_LIMIT_MAX} images per hour.`,
			code: 'image_rate_limit',
			max: IMAGE_RATE_LIMIT_MAX,
			windowSeconds: IMAGE_RATE_LIMIT_WINDOW_SEC,
		} as App.Error);
	}

	// ── Parse & validate body ─────────────────────────────────────────────────
	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		return fail('Invalid JSON body', 400);
	}
	const parsed = schema.safeParse(body);
	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Invalid request', 400);
	}
	const { prompt, aspectRatio, quality, documentId, configId } = parsed.data;

	// ── Validate documentId belongs to team ───────────────────────────────────
	if (documentId) {
		const [doc] = await db
			.select({ id: documents.id })
			.from(documents)
			.where(and(eq(documents.id, documentId), eq(documents.teamId, user.teamId)))
			.limit(1);
		if (!doc) return fail('Document not found or access denied', 404);
	}

	// ── Resolve image config ──────────────────────────────────────────────────
	// Priority:
	//   1. Explicit configId from request (must exist + be image-kind)
	//   2. Team default image config
	//   3. Legacy fallback: any OpenAI text config (for users who only set
	//      up OpenAI for chat and never created a separate image config)
	let cfg = configId
		? await getImageConfigForUse(db, configId, user.teamId)
		: await getDefaultImageConfig(db, user.teamId);

	if (!cfg) {
		cfg = await getFirstOpenAIConfig(db, user.teamId);
	}

	if (!cfg) {
		return fail(
			'No image-generation provider configured. Add an image config in Settings → AI.',
			400
		);
	}
	if (!cfg.apiKey) {
		return fail(`API key for provider '${cfg.provider}' is not set.`, 400);
	}

	// ── Pick provider implementation ──────────────────────────────────────────
	let provider: ImageProvider;
	let providerName: 'openai' | 'replicate';
	switch (cfg.provider) {
		case 'openai':
			provider = new OpenAIImageProvider({
				apiKey: cfg.apiKey,
				baseUrl: cfg.baseUrl,
				model: cfg.model,
			});
			providerName = 'openai';
			break;
		case 'replicate':
			provider = new ReplicateImageProvider({
				apiKey: cfg.apiKey,
				baseUrl: cfg.baseUrl,
				model: cfg.model,
			});
			providerName = 'replicate';
			break;
		default:
			return fail(`Provider '${cfg.provider}' does not support image generation.`, 400);
	}

	// ── Generate image ────────────────────────────────────────────────────────
	let result: Awaited<ReturnType<ImageProvider['generate']>>;
	try {
		result = await provider.generate({
			prompt,
			aspectRatio: aspectRatio as ImageAspectRatio,
			quality: quality as ImageQuality,
			signal: event.request.signal,
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Image generation failed';
		logger.error('Image generation error', {
			error: err,
			userId: user.id,
			provider: providerName,
		});
		return fail(message, 502);
	}

	// ── Materialize image bytes ───────────────────────────────────────────────
	// OpenAI returns base64 directly. Replicate returns a temporary URL —
	// download it now before it expires (~1 h).
	let imageBuffer: Buffer;
	if (result.b64) {
		imageBuffer = Buffer.from(result.b64, 'base64');
	} else if (result.url) {
		// SSRF protection: provider returns a URL we did not construct (Replicate
		// CDN, OpenAI signed URLs). Pass through `safeOutboundFetch` so a
		// malicious or misbehaving provider can't pivot us into the internal
		// network. Closes F-08-004.
		try {
			const { response: dl } = await safeOutboundFetch(result.url, {
				redirect: 'error',
				init: { signal: event.request.signal },
			});
			if (!dl.ok) {
				return fail(
					`Could not download generated image (HTTP ${dl.status}). The provider URL may have expired.`,
					502
				);
			}
			// A3-L-16: cap the download. An unbounded `arrayBuffer()` on a
			// provider-controlled URL is a memory-exhaustion vector. Fast-path on
			// the declared content-length, then stream-read with a HARD byte cap
			// (the header can be absent or lie).
			const declared = Number(dl.headers.get('content-length'));
			if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
				return fail('Generated image exceeds the maximum allowed size.', 502);
			}
			const reader = dl.body?.getReader();
			if (!reader) {
				return fail('Could not download generated image from provider.', 502);
			}
			const chunks: Uint8Array[] = [];
			let total = 0;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				total += value.byteLength;
				if (total > MAX_IMAGE_BYTES) {
					await reader.cancel().catch(() => {});
					return fail('Generated image exceeds the maximum allowed size.', 502);
				}
				chunks.push(value);
			}
			imageBuffer = Buffer.concat(chunks);
		} catch (err) {
			if (err instanceof SsrfError) {
				logger.warn('Generated image URL rejected by SSRF guard', {
					url: result.url,
					code: err.code,
				});
				return fail('Generated image URL rejected by SSRF guard.', 502);
			}
			logger.error('Failed to download generated image from provider URL', {
				url: result.url,
				error: err,
			});
			return fail('Could not download generated image from provider.', 502);
		}
	} else {
		return fail('Provider returned neither image bytes nor a URL.', 502);
	}

	// ── Persist via attachment pipeline ───────────────────────────────────────
	const fileExt = result.mimeType === 'image/webp' ? 'webp' : 'png';
	const filename = `${randomBytes(16).toString('hex')}.${fileExt}`;
	const teamDir = join(UPLOADS_DIR, user.teamId);
	const diskPath = join(teamDir, filename);

	try {
		await mkdir(teamDir, { recursive: true });
		await writeFile(diskPath, imageBuffer);
	} catch (err) {
		logger.error('Failed to write generated image to disk', { error: err });
		return fail('Could not save image to disk.', 500);
	}

	const urlPath = `/uploads/attachments/${user.teamId}/${filename}`;
	const altText = result.revisedPrompt ?? prompt;

	let attachment: { id: string; url: string };
	try {
		attachment = firstRowOrThrow(
			await db
				.insert(attachments)
				.values({
					teamId: user.teamId,
					documentId: documentId ?? null,
					createdById: user.id,
					name: `ai-generated-${filename}`,
					url: urlPath,
					contentType: result.mimeType,
					size: imageBuffer.byteLength,
				})
				.returning(),
			'ai.images.generate:attachment'
		);
	} catch (err) {
		// File is on disk but DB failed — clean up to avoid orphaned files
		await unlink(diskPath).catch((unlinkErr) =>
			logger.warn('Failed to clean up orphaned image file', { diskPath, error: unlinkErr })
		);
		logger.error('DB insert failed after image write', { error: err });
		return fail('Could not save attachment record.', 500);
	}

	// ── Audit log ─────────────────────────────────────────────────────────────
	await logAuditEvent(db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'ai.image.generate',
		resourceType: 'attachment',
		resourceId: attachment.id,
		metadata: {
			provider: providerName,
			model: cfg.model,
			aspectRatio,
			quality,
			sizeBytes: imageBuffer.byteLength,
			configId: cfg.id,
		},
	});

	return ok({
		url: attachment.url,
		attachmentId: attachment.id,
		alt: altText,
		revisedPrompt: result.revisedPrompt ?? null,
		provider: providerName,
	});
};
