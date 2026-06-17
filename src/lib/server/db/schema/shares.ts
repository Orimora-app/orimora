import { pgTable, uuid, text, boolean, timestamp, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { documents } from './documents';

export const shares = pgTable(
	'shares',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		// F-05-017: cascade deleted public share links when the creator's account was
		// removed, even though the document and team still existed. SET NULL keeps
		// the share alive; routes treat NULL createdById as "creator deleted".
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		published: boolean('published').notNull().default(false),
		includeChildDocuments: boolean('include_child_documents').notNull().default(false),
		urlId: text('url_id').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('shares_document_idx').on(t.documentId),
		uniqueIndex('shares_url_id_idx').on(t.urlId),
		// A3-M-36: exactly one share per document — lets createShare upsert via
		// ON CONFLICT instead of a racy select-then-insert (which could create a
		// duplicate share row that revoke would then miss).
		uniqueIndex('shares_document_team_unique').on(t.documentId, t.teamId),
	]
);

export type Share = typeof shares.$inferSelect;
