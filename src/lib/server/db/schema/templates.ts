import { pgTable, text, timestamp, uuid, jsonb, index } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { collections } from './collections';

/**
 * Team-scoped document templates (S.01–S.03).
 * Body is TipTap JSON; `text` is denormalized plain text for search/preview.
 */
export const documentTemplates = pgTable(
	'document_templates',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		/** Label in picker / settings (not the new document title). */
		name: text('name').notNull(),
		/** Default title for documents created from this template. */
		title: text('title').notNull().default('Untitled'),
		emoji: text('emoji'),
		content: jsonb('content').$type<Record<string, unknown>>().notNull(),
		text: text('text').notNull().default(''),
		/** Optional default collection for new documents (must belong to the same team). */
		defaultCollectionId: uuid('default_collection_id').references(() => collections.id, {
			onDelete: 'set null',
		}),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('document_templates_team_id_idx').on(t.teamId)]
);

export type DocumentTemplate = typeof documentTemplates.$inferSelect;
export type NewDocumentTemplate = typeof documentTemplates.$inferInsert;
