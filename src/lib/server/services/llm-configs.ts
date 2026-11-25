import { eq, and, desc } from 'drizzle-orm';
import { teamLlmConfigs } from '#lib/server/db/schema/index.ts';
import type { AiProvider, LlmConfigKind } from '#lib/server/db/schema/llm-configs.ts';
import { encrypt, decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';

import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
export interface LlmConfigPublic {
	id: string;
	label: string;
	provider: AiProvider;
	kind: LlmConfigKind;
	model: string;
	baseUrl: string | null;
	isDefault: boolean;
	hasKey: boolean;
	/** Per-config max tokens (override). NULL → runtime default in API route. Image kind ignores this. */
	maxTokens: number | null;
	createdAt: Date;
}

interface LlmConfigForUse {
	id: string;
	provider: AiProvider;
	kind: LlmConfigKind;
	model: string;
	baseUrl: string | null;
	apiKey: string;
	maxTokens: number | null;
}

// ── Internal helpers ─────────────────────────────────────────────────────────

function rowToPublic(r: typeof teamLlmConfigs.$inferSelect): LlmConfigPublic {
	return {
		id: r.id,
		label: r.label,
		provider: r.provider as AiProvider,
		kind: r.kind as LlmConfigKind,
		model: r.model,
		baseUrl: r.baseUrl,
		isDefault: r.isDefault,
		hasKey: !!r.encryptedApiKey,
		maxTokens: r.maxTokens,
		createdAt: r.createdAt,
	};
}

function rowToForUse(row: typeof teamLlmConfigs.$inferSelect): LlmConfigForUse | null {
	let apiKey = '';
	if (row.encryptedApiKey) {
		try {
			apiKey = decrypt(row.encryptedApiKey, config.llmEncryptionKey);
		} catch (err) {
			logger.error('Failed to decrypt LLM API key', { configId: row.id, error: err });
			return null;
		}
	}
	return {
		id: row.id,
		provider: row.provider as AiProvider,
		kind: row.kind as LlmConfigKind,
		model: row.model,
		baseUrl: row.baseUrl,
		apiKey,
		maxTokens: row.maxTokens,
	};
}

// ── Text configs (chat / completion) ─────────────────────────────────────────
//
// All functions in this section operate exclusively on `kind = 'text'`.
// This is critical: without the filter, an image config (e.g. an OpenAI
// `gpt-image-2` entry) could be picked as the default for chat — which would
// fail at runtime on the chat-completions endpoint.

/** Lists all TEXT LLM configs for a team (without API keys). */
export async function listLlmConfigs(db: Db, teamId: string): Promise<LlmConfigPublic[]> {
	const rows = await db
		.select()
		.from(teamLlmConfigs)
		.where(and(eq(teamLlmConfigs.teamId, teamId), eq(teamLlmConfigs.kind, 'text')))
		.orderBy(desc(teamLlmConfigs.isDefault), desc(teamLlmConfigs.createdAt));
	return rows.map(rowToPublic);
}

/** Creates a new TEXT LLM config, encrypting the API key. */
export async function createLlmConfig(
	db: Db,
	teamId: string,
	input: {
		label: string;
		provider: AiProvider;
		model: string;
		baseUrl?: string | null;
		apiKey?: string | null;
		isDefault?: boolean;
		maxTokens?: number | null;
	}
): Promise<LlmConfigPublic> {
	const encryptedApiKey = input.apiKey ? encrypt(input.apiKey, config.llmEncryptionKey) : null;

	if (input.isDefault) {
		// Only un-default other text configs — image defaults are independent.
		await db
			.update(teamLlmConfigs)
			.set({ isDefault: false })
			.where(and(eq(teamLlmConfigs.teamId, teamId), eq(teamLlmConfigs.kind, 'text')));
	}

	const row = firstRowOrThrow(
		await db
			.insert(teamLlmConfigs)
			.values({
				teamId,
				label: input.label,
				provider: input.provider,
				kind: 'text',
				model: input.model,
				baseUrl: input.baseUrl ?? null,
				encryptedApiKey,
				isDefault: input.isDefault ?? false,
				maxTokens: input.maxTokens ?? null,
			})
			.returning(),
		'createLlmConfig'
	);

	return rowToPublic(row);
}

/** Updates a TEXT config. Pass `apiKey: null` to keep existing key. */
export async function updateLlmConfig(
	db: Db,
	id: string,
	teamId: string,
	input: {
		label?: string;
		model?: string;
		baseUrl?: string | null;
		apiKey?: string | null;
		isDefault?: boolean;
		maxTokens?: number | null;
	}
): Promise<LlmConfigPublic | null> {
	const [existing] = await db
		.select({ id: teamLlmConfigs.id })
		.from(teamLlmConfigs)
		.where(
			and(
				eq(teamLlmConfigs.id, id),
				eq(teamLlmConfigs.teamId, teamId),
				eq(teamLlmConfigs.kind, 'text')
			)
		)
		.limit(1);

	if (!existing) return null;

	if (input.isDefault) {
		await db
			.update(teamLlmConfigs)
			.set({ isDefault: false })
			.where(and(eq(teamLlmConfigs.teamId, teamId), eq(teamLlmConfigs.kind, 'text')));
	}

	const patch: Partial<typeof teamLlmConfigs.$inferInsert> = { updatedAt: new Date() };
	if (input.label !== undefined) patch.label = input.label;
	if (input.model !== undefined) patch.model = input.model;
	if (input.baseUrl !== undefined) patch.baseUrl = input.baseUrl;
	if (input.isDefault !== undefined) patch.isDefault = input.isDefault;
	if (input.maxTokens !== undefined) patch.maxTokens = input.maxTokens;
	if (input.apiKey) patch.encryptedApiKey = encrypt(input.apiKey, config.llmEncryptionKey);

	const [row] = await db
		.update(teamLlmConfigs)
		.set(patch)
		.where(
			and(
				eq(teamLlmConfigs.id, id),
				eq(teamLlmConfigs.teamId, teamId),
				eq(teamLlmConfigs.kind, 'text')
			)
		)
		.returning();

	if (!row) return null;
	return rowToPublic(row);
}

/** Deletes a TEXT or IMAGE config (any kind, identified by id+teamId). */
export async function deleteLlmConfig(db: Db, id: string, teamId: string): Promise<boolean> {
	const result = await db
		.delete(teamLlmConfigs)
		.where(and(eq(teamLlmConfigs.id, id), eq(teamLlmConfigs.teamId, teamId)))
		.returning({ id: teamLlmConfigs.id });
	return result.length > 0;
}

/** Fetches a TEXT config with the decrypted API key – only for internal server use. */
export async function getLlmConfigForUse(
	db: Db,
	id: string,
	teamId: string
): Promise<LlmConfigForUse | null> {
	const [row] = await db
		.select()
		.from(teamLlmConfigs)
		.where(
			and(
				eq(teamLlmConfigs.id, id),
				eq(teamLlmConfigs.teamId, teamId),
				eq(teamLlmConfigs.kind, 'text')
			)
		)
		.limit(1);

	if (!row) return null;
	return rowToForUse(row);
}

/** Fetches the default TEXT config for a team (with decrypted key). */
export async function getDefaultLlmConfig(db: Db, teamId: string): Promise<LlmConfigForUse | null> {
	const [row] = await db
		.select()
		.from(teamLlmConfigs)
		.where(
			and(
				eq(teamLlmConfigs.teamId, teamId),
				eq(teamLlmConfigs.kind, 'text'),
				eq(teamLlmConfigs.isDefault, true)
			)
		)
		.limit(1);

	if (row) return rowToForUse(row);

	// Fall back to the most recently-created text config.
	const [first] = await db
		.select()
		.from(teamLlmConfigs)
		.where(and(eq(teamLlmConfigs.teamId, teamId), eq(teamLlmConfigs.kind, 'text')))
		.orderBy(desc(teamLlmConfigs.createdAt))
		.limit(1);

	if (!first) return null;
	return rowToForUse(first);
}

/**
 * Finds the first OpenAI text-provider config for a team (legacy fallback used
 * by the image-generation route when no image config is present and the user
 * has an OpenAI text key set up). Prefer `getDefaultImageConfig()` when possible.
 */
export async function getFirstOpenAIConfig(
	db: Db,
	teamId: string
): Promise<LlmConfigForUse | null> {
	const [row] = await db
		.select()
		.from(teamLlmConfigs)
		.where(
			and(
				eq(teamLlmConfigs.teamId, teamId),
				eq(teamLlmConfigs.provider, 'openai'),
				eq(teamLlmConfigs.kind, 'text')
			)
		)
		.limit(1);

	if (!row) return null;
	return rowToForUse(row);
}

// ── Image configs (image generation) ─────────────────────────────────────────
//
// Mirror of the text-config functions above, scoped to `kind = 'image'`.
// Image configs hold provider-specific image-generation models:
//   - openai    → gpt-image-2 (uses /images/generations endpoint)
//   - replicate → bytedance/seedream-4 (uses /predictions endpoint)

/** Lists all IMAGE configs for a team (without API keys). */
export async function listImageConfigs(db: Db, teamId: string): Promise<LlmConfigPublic[]> {
	const rows = await db
		.select()
		.from(teamLlmConfigs)
		.where(and(eq(teamLlmConfigs.teamId, teamId), eq(teamLlmConfigs.kind, 'image')))
		.orderBy(desc(teamLlmConfigs.isDefault), desc(teamLlmConfigs.createdAt));
	return rows.map(rowToPublic);
}

/** Creates a new IMAGE config, encrypting the API key. */
export async function createImageConfig(
	db: Db,
	teamId: string,
	input: {
		label: string;
		provider: AiProvider;
		model: string;
		baseUrl?: string | null;
		apiKey?: string | null;
		isDefault?: boolean;
	}
): Promise<LlmConfigPublic> {
	const encryptedApiKey = input.apiKey ? encrypt(input.apiKey, config.llmEncryptionKey) : null;

	if (input.isDefault) {
		// Only un-default other image configs.
		await db
			.update(teamLlmConfigs)
			.set({ isDefault: false })
			.where(and(eq(teamLlmConfigs.teamId, teamId), eq(teamLlmConfigs.kind, 'image')));
	}

	const row = firstRowOrThrow(
		await db
			.insert(teamLlmConfigs)
			.values({
				teamId,
				label: input.label,
				provider: input.provider,
				kind: 'image',
				model: input.model,
				baseUrl: input.baseUrl ?? null,
				encryptedApiKey,
				isDefault: input.isDefault ?? false,
				maxTokens: null,
			})
			.returning(),
		'createImageLlmConfig'
	);

	return rowToPublic(row);
}

/** Updates an IMAGE config. Pass `apiKey: null` to keep existing key. */
export async function updateImageConfig(
	db: Db,
	id: string,
	teamId: string,
	input: {
		label?: string;
		model?: string;
		baseUrl?: string | null;
		apiKey?: string | null;
		isDefault?: boolean;
	}
): Promise<LlmConfigPublic | null> {
	const [existing] = await db
		.select({ id: teamLlmConfigs.id })
		.from(teamLlmConfigs)
		.where(
			and(
				eq(teamLlmConfigs.id, id),
				eq(teamLlmConfigs.teamId, teamId),
				eq(teamLlmConfigs.kind, 'image')
			)
		)
		.limit(1);

	if (!existing) return null;

	if (input.isDefault) {
		await db
			.update(teamLlmConfigs)
			.set({ isDefault: false })
			.where(and(eq(teamLlmConfigs.teamId, teamId), eq(teamLlmConfigs.kind, 'image')));
	}

	const patch: Partial<typeof teamLlmConfigs.$inferInsert> = { updatedAt: new Date() };
	if (input.label !== undefined) patch.label = input.label;
	if (input.model !== undefined) patch.model = input.model;
	if (input.baseUrl !== undefined) patch.baseUrl = input.baseUrl;
	if (input.isDefault !== undefined) patch.isDefault = input.isDefault;
	if (input.apiKey) patch.encryptedApiKey = encrypt(input.apiKey, config.llmEncryptionKey);

	const [row] = await db
		.update(teamLlmConfigs)
		.set(patch)
		.where(
			and(
				eq(teamLlmConfigs.id, id),
				eq(teamLlmConfigs.teamId, teamId),
				eq(teamLlmConfigs.kind, 'image')
			)
		)
		.returning();

	if (!row) return null;
	return rowToPublic(row);
}

/** Fetches a specific IMAGE config with the decrypted API key. */
export async function getImageConfigForUse(
	db: Db,
	id: string,
	teamId: string
): Promise<LlmConfigForUse | null> {
	const [row] = await db
		.select()
		.from(teamLlmConfigs)
		.where(
			and(
				eq(teamLlmConfigs.id, id),
				eq(teamLlmConfigs.teamId, teamId),
				eq(teamLlmConfigs.kind, 'image')
			)
		)
		.limit(1);

	if (!row) return null;
	return rowToForUse(row);
}

/** Fetches the default IMAGE config for a team (with decrypted key). */
export async function getDefaultImageConfig(
	db: Db,
	teamId: string
): Promise<LlmConfigForUse | null> {
	const [row] = await db
		.select()
		.from(teamLlmConfigs)
		.where(
			and(
				eq(teamLlmConfigs.teamId, teamId),
				eq(teamLlmConfigs.kind, 'image'),
				eq(teamLlmConfigs.isDefault, true)
			)
		)
		.limit(1);

	if (row) return rowToForUse(row);

	const [first] = await db
		.select()
		.from(teamLlmConfigs)
		.where(and(eq(teamLlmConfigs.teamId, teamId), eq(teamLlmConfigs.kind, 'image')))
		.orderBy(desc(teamLlmConfigs.createdAt))
		.limit(1);

	if (!first) return null;
	return rowToForUse(first);
}
