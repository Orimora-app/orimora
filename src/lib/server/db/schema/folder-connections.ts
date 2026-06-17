import {
	pgTable,
	uuid,
	text,
	timestamp,
	jsonb,
	boolean,
	integer,
	index,
} from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { collections } from './collections';
import { apiKeys } from './api-keys';

/**
 * Folder-connection targets (design-publishing-model §2):
 *   - `static_site`  → Starlight/Astro/Hugo: always-current build pull (+ deploy hook)
 *   - `cms`          → WordPress/Kirby: admin-initiated seed-as-draft pull
 *   - `git_mirror`   → Orimora PUSHES the collection's published docs as Markdown to a repo
 *
 * static_site/cms are PULL (backed by a read key, `api_key_id`); git_mirror is PUSH
 * (no read key — repo + PAT live encrypted in `config_encrypted`).
 */
export const FOLDER_CONNECTION_SERVICE_TYPES = ['static_site', 'cms', 'git_mirror'] as const;
export type FolderConnectionServiceType = (typeof FOLDER_CONNECTION_SERVICE_TYPES)[number];

/** Optional per-connection settings (e.g. a static-site deploy hook). */
export interface FolderConnectionOptions {
	/** Build-hook URL POSTed on publish (static_site only). */
	deployHookUrl?: string;
}

/**
 * The git-mirror push config, stored AES-256-GCM-encrypted in `config_encrypted`
 * (key: `gitMirrorEncryptionKey`). The PAT never appears in plaintext / `options` / logs.
 */
export interface FolderConnectionGitMirrorConfig {
	repoUrl: string;
	branch: string;
	pathPrefix: string;
	commitMessageTemplate: string;
	httpsToken: string;
}

/**
 * A first-class "folder X → service Y" connection. For pull (static_site/cms),
 * access rides on the linked restricted read key + api_key_collection_scopes ACL.
 * For push (git_mirror), `config_encrypted` holds the repo + PAT and `api_key_id`
 * is null. App-level invariant (fail-closed) enforces the per-type column shape.
 */
export const folderConnections = pgTable(
	'folder_connections',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		collectionId: uuid('collection_id')
			.notNull()
			.references(() => collections.id, { onDelete: 'cascade' }),
		/** One of FOLDER_CONNECTION_SERVICE_TYPES — validated at the app layer. */
		serviceType: text('service_type').notNull().$type<FolderConnectionServiceType>(),
		/** Read credential for pull types (null for git_mirror). */
		apiKeyId: uuid('api_key_id').references(() => apiKeys.id, { onDelete: 'cascade' }),
		/** AES-256-GCM blob of FolderConnectionGitMirrorConfig (git_mirror only). */
		configEncrypted: text('config_encrypted'),
		options: jsonb('options').notNull().default({}).$type<FolderConnectionOptions>(),
		/** Auto-paused (false) for git_mirror when the failure rate exceeds the threshold. */
		enabled: boolean('enabled').notNull().default(true),
		lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
		lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
		lastErrorMessage: text('last_error_message'),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('folder_connections_team_idx').on(t.teamId),
		index('folder_connections_collection_idx').on(t.collectionId),
		index('folder_connections_api_key_idx').on(t.apiKeyId),
	]
);

/** Git-mirror sync history — the rolling window for auto-pause analysis. */
export const gitMirrorDeliveries = pgTable(
	'git_mirror_deliveries',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		connectionId: uuid('connection_id').references(() => folderConnections.id, {
			onDelete: 'cascade',
		}),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		trigger: text('trigger').notNull(),
		status: text('status').notNull(),
		durationMs: integer('duration_ms'),
		errorMessage: text('error_message'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('git_mirror_deliveries_connection_created_idx').on(t.connectionId, t.createdAt),
		index('git_mirror_deliveries_team_idx').on(t.teamId),
	]
);

export type FolderConnection = typeof folderConnections.$inferSelect;
export type NewFolderConnection = typeof folderConnections.$inferInsert;
export type GitMirrorDelivery = typeof gitMirrorDeliveries.$inferSelect;
