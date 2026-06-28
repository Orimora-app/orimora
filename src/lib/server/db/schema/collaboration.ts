import {
	pgTable,
	uuid,
	timestamp,
	customType,
	pgEnum,
	bigserial,
	index,
} from 'drizzle-orm/pg-core';
import { documents } from './documents';
import { teams } from './teams';
import { users } from './users';

const bytea = customType<{ data: Buffer }>({
	dataType() {
		return 'bytea';
	},
});

/**
 * Stores the Yjs document state for real-time collaboration.
 * One row per document – updated on every debounced persistence cycle.
 */
export const yjsDocuments = pgTable('yjs_documents', {
	documentId: uuid('document_id')
		.primaryKey()
		.references(() => documents.id, { onDelete: 'cascade' }),
	state: bytea('state').notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type YjsDocument = typeof yjsDocuments.$inferSelect;

/**
 * Where a persisted body change came from (collaborative-history attribution,
 * Option C). The author is taken from the authenticated connection/actor, never
 * the client; the origin records the surface.
 */
export const DOCUMENT_UPDATE_ORIGINS = [
	'editor',
	'mcp',
	'rest',
	'restore',
	'import',
	'system',
] as const;
export type DocumentUpdateOrigin = (typeof DOCUMENT_UPDATE_ORIGINS)[number];
export const documentUpdateOriginEnum = pgEnum('document_update_origin', DOCUMENT_UPDATE_ORIGINS);

/**
 * Append-only log of Yjs updates (deltas) = the collaborative document history
 * (Option C). Each row is one persisted change tagged with author + time +
 * origin; replaying the deltas for a document reconstructs any past state. The
 * squashed `yjs_documents.state` stays the fast live-load state; this is the
 * history truth. `seq` is a global monotone order (per-doc subsequence ordered
 * by it). See `audit/2026-06-28-collaborative-history-design.md`.
 */
export const documentUpdates = pgTable(
	'document_updates',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		seq: bigserial('seq', { mode: 'number' }).notNull(),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		/** Author of the change; `set null` on account deletion (DSGVO). */
		authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
		origin: documentUpdateOriginEnum('origin').notNull(),
		/** The Yjs update (delta), or a merged author-burst. */
		update: bytea('update').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('document_updates_doc_seq_idx').on(t.documentId, t.seq)]
);

export type DocumentUpdate = typeof documentUpdates.$inferSelect;
