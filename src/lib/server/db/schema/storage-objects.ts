import { bigint, index, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';

/**
 * Discriminator for what subsystem owns the file. Drives quota grouping
 * in the admin UI ("Anhänge", "Avatare", "Team-Logo") and lets the FS
 * cleanup script know which directory to remove from.
 */
export const STORAGE_OBJECT_KINDS = ['attachment', 'avatar', 'team_logo'] as const;
export type StorageObjectKind = (typeof STORAGE_OBJECT_KINDS)[number];

export const storageObjectKindEnum = pgEnum('storage_object_kind', STORAGE_OBJECT_KINDS);

/**
 * Single source-of-truth for byte accounting across every file-write
 * pathway (attachments, avatars, team logos). One row per file on disk.
 *
 * Why a separate table instead of per-subsystem `size` columns?
 *   - `attachments` already had `size` but `users.avatar_url` and
 *     `teams.preferences.logoUrl` did not, so any quota aggregation that
 *     hit only `attachments.size` would silently under-count.
 *   - Adding cross-subsystem aggregation (team total, user total,
 *     per-kind breakdown) reduces to one `SUM` per scope.
 *   - The "billing surface" can grow (exports, AI-generated images, …)
 *     without each new file type needing a bespoke quota change.
 *
 * The legacy URL columns (`attachments.url`, `users.avatar_url`,
 * `teams.preferences.logoUrl`) stay populated so existing reads stay
 * JOIN-free. `storage_objects` is additive — never the only place a
 * URL lives, so a row deletion is recoverable from the legacy column
 * if the FS file still exists.
 *
 * See migration 0059_storage_quota_foundation.sql for the FK-cascade
 * matrix and the rationale for each direction.
 */
export const storageObjects = pgTable(
	'storage_objects',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		/**
		 * Team that owns the bytes for quota purposes. CASCADE on team
		 * deletion — a deleted team's files are billed to nobody and the
		 * cleanup script uses this column to walk the deletion roster.
		 */
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		/**
		 * Who uploaded the file. SET NULL when the uploader is deleted —
		 * the file (and its byte count) outlives the uploader, same
		 * rationale as `documents.created_by_id → SET NULL`.
		 */
		ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
		kind: storageObjectKindEnum('kind').notNull(),
		/**
		 * Public URL path served by the static handler, e.g.
		 *   /uploads/attachments/{teamId}/{file}
		 *   /avatars/{file}
		 *   /logos/{file}
		 * UNIQUE so a runaway double-insert can't silently double-count.
		 */
		urlPath: text('url_path').notNull().unique(),
		/**
		 * Byte count from `File.size` at upload time. Stored as `bigint`
		 * because team-wide aggregates can comfortably exceed the
		 * `integer` ceiling (~2.1 GB) on busy teams.
		 *
		 * `CHECK >= 0` mirrors the SQL-side guard in migration 0059 so
		 * neither the Drizzle insert nor a hand-written SQL update can
		 * smuggle in a negative value to game the quota maths.
		 */
		sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('storage_objects_team_kind_idx').on(t.teamId, t.kind),
		index('storage_objects_owner_idx').on(t.ownerUserId),
	]
);

export type StorageObject = typeof storageObjects.$inferSelect;
export type NewStorageObject = typeof storageObjects.$inferInsert;
