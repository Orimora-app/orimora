import { pgTable, uuid, timestamp, index, primaryKey } from 'drizzle-orm/pg-core';
import { documents } from './documents';
import { teams } from './teams';

/**
 * Tracks internal document links: whenever document A links to document B,
 * we store a row here. Updated on every document save.
 */
export const documentLinks = pgTable(
	'document_links',
	{
		/** The document that contains the link (source) */
		sourceId: uuid('source_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		/** The document being linked to (target / backlink) */
		targetId: uuid('target_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.sourceId, t.targetId] }),
		index('document_links_target_idx').on(t.targetId),
		index('document_links_team_idx').on(t.teamId),
	]
);
