import {
	pgTable,
	pgEnum,
	text,
	uuid,
	boolean,
	timestamp,
	integer,
	index,
} from 'drizzle-orm/pg-core';
import { teams } from './teams';

/**
 * All providers ever supported. Some providers (e.g. `replicate`) are image-only,
 * others (e.g. `ollama`) are text-only. The `kind` column on the row narrows
 * which subset is actually applicable.
 */
export const AI_PROVIDERS = [
	'openai',
	'anthropic',
	'google',
	'openrouter',
	'ollama',
	'custom',
	'replicate',
] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** Providers usable for chat / completion / streaming text. */
export const TEXT_PROVIDERS = [
	'openai',
	'anthropic',
	'google',
	'openrouter',
	'ollama',
	'custom',
] as const satisfies readonly AiProvider[];
export type TextProvider = (typeof TEXT_PROVIDERS)[number];

/** Providers usable for image generation. */
export const IMAGE_PROVIDERS = ['openai', 'replicate'] as const satisfies readonly AiProvider[];
/**
 * Named with `Name` suffix to avoid collision with the runtime
 * `ImageProvider` interface in `#lib/server/ai/image-types.ts`.
 */
export type ImageProviderName = (typeof IMAGE_PROVIDERS)[number];

/**
 * Distinguishes whether a config is meant for text (chat completions) or image
 * generation. Same table, different feature surface — a team can have both an
 * "OpenAI for chat" and an "OpenAI for images" entry sharing the same API key
 * if they want.
 */
export const LLM_CONFIG_KINDS = ['text', 'image'] as const;
export type LlmConfigKind = (typeof LLM_CONFIG_KINDS)[number];

/**
 * F-05-012: DB-level type safety for provider + kind. Pre-fix both columns
 * were `text` with TypeScript-only casts — a direct SQL INSERT could bypass
 * the cast and store any string. Adding a new value requires an explicit
 * `ALTER TYPE ... ADD VALUE` migration (documented trade-off vs. text).
 */
export const aiProviderEnum = pgEnum('ai_provider', AI_PROVIDERS);
export const llmConfigKindEnum = pgEnum('llm_config_kind', LLM_CONFIG_KINDS);

export const teamLlmConfigs = pgTable(
	'team_llm_configs',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		label: text('label').notNull(),
		provider: aiProviderEnum('provider').notNull(),
		/**
		 * Discriminator: 'text' for chat / completion configs, 'image' for image
		 * generation. All existing rows defaulted to 'text' in migration 0042.
		 */
		kind: llmConfigKindEnum('kind').notNull().default('text'),
		/**
		 * Base URL for the API endpoint.
		 * Required for: ollama, custom, openrouter.
		 * Optional override for openai (e.g. Azure OpenAI).
		 * Replicate uses a hardcoded base URL (api.replicate.com) — kept null.
		 */
		baseUrl: text('base_url'),
		/**
		 * Provider-specific model identifier. Examples:
		 *   text  · openai     → "gpt-4o", "gpt-4o-mini"
		 *   text  · anthropic  → "claude-3-5-sonnet-20241022"
		 *   image · openai     → "gpt-image-2"
		 *   image · replicate  → "bytedance/seedream-4" (or "owner/name:versionhash")
		 */
		model: text('model').notNull(),
		/**
		 * API key encrypted with AES-256-GCM.
		 * Format: `hex(iv):hex(authTag):hex(ciphertext)`
		 * Null for Ollama (no auth required).
		 */
		encryptedApiKey: text('encrypted_api_key'),
		/**
		 * When true this config is the default for its `kind`. The application
		 * enforces "at most one default per (team, kind)" — switching one to
		 * default un-sets the previous one for the same kind only.
		 */
		isDefault: boolean('is_default').notNull().default(false),
		/**
		 * Maximum tokens the provider may generate per response. Forwarded as
		 * `max_tokens` (OpenAI/Anthropic) or `maxOutputTokens` (Gemini). When NULL
		 * the runtime default of 16384 is used. Range is enforced in the API route.
		 * Ignored for `kind='image'` configs.
		 */
		maxTokens: integer('max_tokens'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(table) => ({
		teamKindIdx: index('team_llm_configs_team_kind_idx').on(table.teamId, table.kind),
	})
);

export type TeamLlmConfig = typeof teamLlmConfigs.$inferSelect;
export type NewTeamLlmConfig = typeof teamLlmConfigs.$inferInsert;
