import {
	pgTable,
	uuid,
	text,
	timestamp,
	index,
	jsonb,
	boolean,
	uniqueIndex,
	pgEnum,
} from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { collections } from './collections';
import { documents } from './documents';

/** Available API key permission scopes */
export const API_KEY_SCOPES = ['read', 'write', 'admin'] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** Per-collection access levels assignable to an API key */
export const API_KEY_ACCESS_LEVELS = ['none', 'read', 'read_write'] as const;
export type ApiKeyAccessLevel = (typeof API_KEY_ACCESS_LEVELS)[number];

export const apiKeyAccessLevelEnum = pgEnum('api_key_access_level', API_KEY_ACCESS_LEVELS);

export const apiKeys = pgTable(
	'api_keys',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		/** Human-readable label, e.g. "Obsidian Plugin" */
		name: text('name').notNull(),
		/** SHA-256 HMAC of the raw token (never stored plain) */
		keyHash: text('key_hash').notNull().unique(),
		/** First 8 chars of the raw token for display, e.g. "kb_abc123..." */
		keyPrefix: text('key_prefix').notNull(),
		/** Permission scopes: "read" (list/get/search), "write" (create/update/delete), "admin" (team settings) */
		scopes: jsonb('scopes').$type<ApiKeyScope[]>().notNull().default(['read', 'write']),
		/**
		 * When true, the key operates in allowlist mode: only collections/documents
		 * explicitly listed in api_key_collection_scopes / api_key_document_overrides
		 * are accessible. When false (default), the key sees everything in the team.
		 */
		restrictedMode: boolean('restricted_mode').notNull().default(false),
		/**
		 * When true, read endpoints expose only published documents for this key,
		 * regardless of any consumer-supplied status filter (folder-share Threat T1).
		 */
		publishedOnly: boolean('published_only').notNull().default(false),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('api_keys_team_idx').on(t.teamId),
		index('api_keys_user_idx').on(t.userId),
		// F-05-019: a partial index WHERE revoked_at IS NULL is also applied via
		// migration 0050_schema_quick_wins.sql (Drizzle schema does not expose
		// partial-index WHERE clauses natively).
	]
);

export type ApiKey = typeof apiKeys.$inferSelect;

/**
 * Per-collection access scope for an API key.
 * Only relevant when the parent api_key has restrictedMode = true.
 */
export const apiKeyCollectionScopes = pgTable(
	'api_key_collection_scopes',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		apiKeyId: uuid('api_key_id')
			.notNull()
			.references(() => apiKeys.id, { onDelete: 'cascade' }),
		collectionId: uuid('collection_id')
			.notNull()
			.references(() => collections.id, { onDelete: 'cascade' }),
		/** 'none' = invisible, 'read' = read-only, 'read_write' = full access */
		access: apiKeyAccessLevelEnum('access').notNull().default('read'),
	},
	(t) => [
		uniqueIndex('akcs_key_collection').on(t.apiKeyId, t.collectionId),
		index('akcs_key_idx').on(t.apiKeyId),
	]
);

export type ApiKeyCollectionScope = typeof apiKeyCollectionScopes.$inferSelect;

/**
 * Per-document access override for an API key.
 * Takes precedence over the parent collection's scope.
 */
export const apiKeyDocumentOverrides = pgTable(
	'api_key_document_overrides',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		apiKeyId: uuid('api_key_id')
			.notNull()
			.references(() => apiKeys.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		/** 'none' = invisible, 'read' = read-only, 'read_write' = full access */
		access: apiKeyAccessLevelEnum('access').notNull().default('read'),
	},
	(t) => [
		uniqueIndex('akdo_key_doc').on(t.apiKeyId, t.documentId),
		index('akdo_key_idx').on(t.apiKeyId),
	]
);

export type ApiKeyDocumentOverride = typeof apiKeyDocumentOverrides.$inferSelect;
