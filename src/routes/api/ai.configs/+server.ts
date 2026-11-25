import type { RequestHandler } from './$types';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	listLlmConfigs,
	createLlmConfig,
	updateLlmConfig,
	deleteLlmConfig,
} from '#lib/server/services/llm-configs.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import { testProviderConnection, listModels } from '#lib/server/ai/index.ts';
import { getLlmConfigForUse } from '#lib/server/services/llm-configs.ts';
import { AI_PROVIDERS } from '#lib/server/db/schema/llm-configs.ts';
import { assertSafeUnfurlUrl, UnfurlError } from '#lib/server/services/url-unfurl.ts';

/**
 * Validates a custom base URL for SSRF safety.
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

/** Hard upper bound to prevent runaway costs; lower bound enforces sensible output. */
const MAX_TOKENS_MIN = 256;
const MAX_TOKENS_MAX = 200_000;

const createSchema = z.object({
	label: z.string().min(1).max(100),
	provider: z.enum(AI_PROVIDERS as unknown as [string, ...string[]]),
	model: z.string().min(1).max(200),
	baseUrl: z.string().url().optional().nullable(),
	apiKey: z.string().optional().nullable(),
	isDefault: z.boolean().optional(),
	maxTokens: z.number().int().min(MAX_TOKENS_MIN).max(MAX_TOKENS_MAX).optional().nullable(),
});

const updateSchema = createSchema
	.omit({ provider: true })
	.extend({ id: z.string().uuid() })
	.partial()
	.required({ id: true });

const deleteSchema = z.object({ id: z.string().uuid() });
const testSchema = z.object({ id: z.string().uuid() });
const listModelsSchema = z.object({
	provider: z.enum(AI_PROVIDERS as unknown as [string, ...string[]]),
	// Not `.url()`: Ollama is used with an empty base (defaults to localhost).
	baseUrl: z.string().max(2048).optional().nullable(),
	apiKey: z.string().max(512).optional().nullable(),
});

/**
 * GET /api/ai.configs – provider configs for the team.
 *
 * Every member learns whether AI is set up (`configured`), which the editor
 * needs to show a setup hint. The configs themselves (labels, models, base
 * URLs of possibly internal hosts) go only to holders of `settings.ai`.
 */
export const GET: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	const configs = await listLlmConfigs(event.locals.db, user.teamId);
	const canManage = can(capabilityUser, 'settings.ai');
	return Response.json({
		configs: canManage ? configs : [],
		configured: configs.length > 0,
		canManage,
	});
};

/**
 * POST /api/ai.configs – create | update | delete | test
 *
 * F-08-002: every mutating action requires the `settings.ai` capability.
 * Without this gate any team member could redirect prompts through their own
 * server by setting an attacker-controlled baseUrl as default.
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
		if (!ok) throw error(404, 'Config not found');
		// F-06-007: insider-threat audit trail for AI config mutations.
		await logAuditEvent(db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'llm_config.delete',
			resourceType: 'llm_config',
			resourceId: parsed.data.id,
			ipAddress: event.getClientAddress(),
		}).catch(() => {});
		return Response.json({ ok: true });
	}

	if (action === 'test') {
		const parsed = testSchema.safeParse(body);
		if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid');
		const cfg = await getLlmConfigForUse(db, parsed.data.id, user.teamId);
		if (!cfg) throw error(404, 'Config not found');
		const result = await testProviderConnection(cfg);
		return Response.json(result);
	}

	if (action === 'listModels') {
		const parsed = listModelsSchema.safeParse(body);
		if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid');
		// Read-only discovery; SSRF-safe inside listModels (aiProviderFetch, with
		// allowLocalNetwork only for Ollama). No DB write, no audit.
		const result = await listModels({
			provider: parsed.data.provider as (typeof AI_PROVIDERS)[number],
			baseUrl: parsed.data.baseUrl ?? null,
			apiKey: parsed.data.apiKey ?? undefined,
		});
		return Response.json(result);
	}

	if (action === 'update') {
		const parsed = updateSchema.safeParse(body);
		if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid');
		const { id, ...rest } = parsed.data;
		await validateBaseUrl(rest.baseUrl);
		const updated = await updateLlmConfig(db, id, user.teamId, rest);
		if (!updated) throw error(404, 'Config not found');
		// F-06-007: log whether the API key was rotated (key value never logged).
		await logAuditEvent(db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'llm_config.update',
			resourceType: 'llm_config',
			resourceId: id,
			metadata: { hasApiKeyChanged: !!rest.apiKey, model: rest.model ?? null },
			ipAddress: event.getClientAddress(),
		}).catch(() => {});
		return Response.json({ config: updated });
	}

	const parsed = createSchema.safeParse(body);
	if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? 'Invalid');
	await validateBaseUrl(parsed.data.baseUrl);
	const cfg = await createLlmConfig(db, user.teamId, {
		...parsed.data,
		provider: parsed.data.provider as (typeof AI_PROVIDERS)[number],
	});
	// F-06-007: audit trail for new LLM config (provider + model, no secrets).
	await logAuditEvent(db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'llm_config.create',
		resourceType: 'llm_config',
		resourceId: cfg.id,
		metadata: { provider: cfg.provider, model: cfg.model },
		ipAddress: event.getClientAddress(),
	}).catch(() => {});
	return Response.json({ config: cfg });
};
