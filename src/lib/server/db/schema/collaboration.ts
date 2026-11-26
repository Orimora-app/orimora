import {
	pgTable,
	uuid,
	timestamp,
	customType,
	pgEnum,
	bigserial,
	bigint,
	text,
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
	/**
	 * Origin of the Yjs state, set when the row is created and never changed. A
	 * browser's local buffer from another generation must not be merged (design
	 * v3, §6.3): its updates would duplicate the text of a rebuilt state.
	 */
	generation: uuid('generation').notNull().defaultRandom(),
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

/**
 * Periodic full-state snapshot of the history log (Option C, Phase 2). A snapshot
 * at `up_to_seq` is `Y.encodeStateAsUpdate` of the document replayed through that
 * seq, so reconstruction = nearest snapshot ≤ target + replay of the trailing
 * window (not replay-from-zero). Also the anchor that lets old deltas be GC'd
 * later (Phase 2b). One document has many snapshots over its lifetime.
 */
export const documentSnapshots = pgTable(
	'document_snapshots',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		/** Highest update `seq` included in this snapshot. */
		upToSeq: bigint('up_to_seq', { mode: 'number' }).notNull(),
		state: bytea('state').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('document_snapshots_doc_seq_idx').on(t.documentId, t.upToSeq)]
);

export type DocumentSnapshot = typeof documentSnapshots.$inferSelect;

/**
 * Named, restorable milestone in a document's history (Option C, Phase 4 / R4b).
 * Points at a log position (`at_seq`); the state is reconstructed on demand from
 * snapshot+window (no duplicated full state). Survives delta-GC (Phase 2b).
 */
export const documentCheckpoints = pgTable(
	'document_checkpoints',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		label: text('label').notNull(),
		/** History position this checkpoint marks. */
		atSeq: bigint('at_seq', { mode: 'number' }).notNull(),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('document_checkpoints_doc_idx').on(t.documentId)]
);

export type DocumentCheckpoint = typeof documentCheckpoints.$inferSelect;
