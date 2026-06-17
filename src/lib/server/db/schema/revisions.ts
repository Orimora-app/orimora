import { pgTable, text, timestamp, uuid, jsonb, integer, index } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { documents } from './documents';

export const documentRevisions = pgTable(
	'document_revisions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		title: text('title'),
		content: jsonb('content'),
		/** Copy of document.revision at the time this snapshot was taken */
		revision: integer('revision').notNull().default(1),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('document_revisions_document_id_idx').on(t.documentId),
		index('document_revisions_team_id_idx').on(t.teamId),
	]
);
