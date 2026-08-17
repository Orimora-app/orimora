import { pgTable, text, timestamp, uuid, integer, index, unique } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { documents } from './documents';

export const attachments = pgTable(
	'attachments',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id').references(() => documents.id, { onDelete: 'set null' }),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		/** Original filename */
		name: text('name').notNull(),
		/** Public URL path (e.g. /uploads/teamId/uuid.ext) */
		url: text('url').notNull(),
		/** MIME type */
		contentType: text('content_type').notNull(),
		/** File size in bytes */
		size: integer('size').notNull().default(0),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		/**
		 * Dereference GC (mark-and-sweep): timestamp when this attachment was last
		 * observed unreferenced by any document/revision content. NULL = referenced
		 * or not yet evaluated. The sweep deletes rows whose flag is older than the
		 * grace window. See `sweepDereferencedAttachments` in services/attachments.ts.
		 */
		unreferencedSince: timestamp('unreferenced_since', { withTimezone: true }),
	},
	(t) => [
		index('attachments_team_id_idx').on(t.teamId),
		index('attachments_document_id_idx').on(t.documentId),
	]
);

/**
 * TD-3: every local image src a document's content EVER contained, captured at
 * `persistContent` (the single content writer). The dereference GC unions this
 * into its reference set so an image that only lives in a PAST collaborative-
 * history state (added, later removed from the live doc) is not swept — the
 * history stores binary Yjs state the GC cannot scan. Rows die with their
 * document (cascade): deliberate over-protection — an image referenced only by
 * pruned history entries stays alive as long as the document exists, which is
 * cheap compared to a broken image on point-in-time restore.
 */
export const documentHistoryImageRefs = pgTable(
	'document_history_image_refs',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		/** Public URL path exactly as it appears in content (e.g. /uploads/attachments/...). */
		urlPath: text('url_path').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('document_history_image_refs_team_idx').on(t.teamId),
		unique('document_history_image_refs_doc_url_unique').on(t.documentId, t.urlPath),
	]
);
