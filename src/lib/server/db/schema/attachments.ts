import { pgTable, text, timestamp, uuid, integer, index } from 'drizzle-orm/pg-core';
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
