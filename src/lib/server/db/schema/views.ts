import { pgTable, timestamp, uuid, primaryKey, index } from 'drizzle-orm/pg-core';
import { users } from './users';
import { documents } from './documents';
import { teams } from './teams';

/**
 * Tracks the last time a user viewed a document.
 * One row per (userId, documentId) — upserted on every page view.
 */
export const documentViews = pgTable(
	'document_views',
	{
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		viewedAt: timestamp('viewed_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.documentId] }),
		index('document_views_user_id_viewed_at_idx').on(t.userId, t.viewedAt),
	]
);
