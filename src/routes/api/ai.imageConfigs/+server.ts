import type { RequestHandler } from './$types';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, requireCapabilityUser } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	listImageConfigs,
	createImageConfig,
	updateImageConfig,
	deleteLlmConfig,
	getImageConfigForUse,
} from '#lib/server/services/llm-configs.ts';
import { IMAGE_PROVIDERS } from '#lib/server/db/schema/llm-configs.ts';
import { assertSafeUnfurlUrl, UnfurlError } from '#lib/server/services/url-unfurl.ts';
import { testImageProviderConnection } from '#lib/server/ai/index.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';

/**
 * Validates a custom base URL for SSRF safety. Mirrors `/api/ai.configs`.
 * Only HTTPS + public IPs are allowed. Localhost is blocked unless empty/null.
 *
 * Async because `assertSafeUnfurlUrl` performs DNS resolution to defeat
 * DNS-rebinding attacks. Caller MUST await — F-08-001 was caused by missing await.
 */
async function validateBaseUrl(baseUrl: string | null | undefined): Promise<void> {
	if (!baseUrl) return;
	try {
		await assertSafeUnfurlUrl(baseUrl);
	} catch (e) {
		const code = e instanceof UnfurlError ? e.code : 'INVALID_URL';
		throw error(422, `Invalid base URL: ${code}`);
	}
}

const createSchema = z.object({
	label: z.string().min(1).max(100),
	provider: z.enum(IMAGE_PROVIDERS as unknown as [string, ...string[]]),
	model: z.string().min(1).max(200),
	baseUrl: z.string().url().optional().nullable(),
	apiKey: z.string().optional().nullable(),
	isDefault: z.boolean().optional(),
});

const updateSchema = createSchema
	.omit({ provider: true })
	.extend({ id: z.string().uuid() })
	.partial()
	.required({ id: true });

const deleteSchema = z.object({ id: z.string().uuid() });
const testSchema = z.object({ id: z.string().uuid() });

/** GET /api/ai.imageConfigs — list all image-kind configs for the team. */
export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const configs = await listImageConfigs(event.locals.db, user.teamId);
	return Response.json({ configs });
};

/**
 * POST /api/ai.imageConfigs — create | update | delete (action multiplexed).
 *
 * F-08-002: every mutating action requires the `settings.ai` capability.
 * Without this gate any team member could redirect image generation through
 * an attacker-controlled provider URL.
 */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.ai')) {
		throw error(403, 'Insufficient permissions: settings.ai required');
	}
	const { db } = event.locals;

	const body = await event.request.json().catch(() => null);
	const action = body?.action as string | undefined;

	if (action === 'delete') {
		const parsed = deleteSchema.safeParse(body);
		if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid');
		const ok = await deleteLlmConfig(db, parsed.data.id, user.teamId);
		if (!ok) throw error(404, 'Image config not found');
		await logAuditEvent(db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'image_config.delete',
			resourceType: 'image_config',
			resourceId: parsed.data.id,
			ipAddress: event.getClientAddress(),
		}).catch(() => {});
		return Response.json({ ok: true });
	}

	if (action === 'test') {
		const parsed = testSchema.safeParse(body);
		if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid');
		const cfg = await getImageConfigForUse(db, parsed.data.id, user.teamId);
		if (!cfg) throw error(404, 'Image config not found');
		if (!cfg.apiKey)
			return Response.json({ ok: false, error: 'No API key configured for this provider.' });
		const result = await testImageProviderConnection({
			provider: cfg.provider,
			apiKey: cfg.apiKey,
			baseUrl: cfg.baseUrl,
		});
		return Response.json(result);
	}

	if (action === 'update') {
		const parsed = updateSchema.safeParse(body);
		if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid');
		const { id, ...rest } = parsed.data;
		await validateBaseUrl(rest.baseUrl);
		const updated = await updateImageConfig(db, id, user.teamId, rest);
		if (!updated) throw error(404, 'Image config not found');
		await logAuditEvent(db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'image_config.update',
			resourceType: 'image_config',
			resourceId: id,
			metadata: { hasApiKeyChanged: !!rest.apiKey, model: rest.model ?? null },
			ipAddress: event.getClientAddress(),
		}).catch(() => {});
		return Response.json({ config: updated });
	}

	const parsed = createSchema.safeParse(body);
	if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid');
	await validateBaseUrl(parsed.data.baseUrl);
	const cfg = await createImageConfig(db, user.teamId, {
		...parsed.data,
		provider: parsed.data.provider as (typeof IMAGE_PROVIDERS)[number],
	});
	await logAuditEvent(db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'image_config.create',
		resourceType: 'image_config',
		resourceId: cfg.id,
		metadata: { provider: cfg.provider, model: cfg.model },
		ipAddress: event.getClientAddress(),
	}).catch(() => {});
	return Response.json({ config: cfg });
};
