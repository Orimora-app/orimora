import { pgTable, text, timestamp, uuid, unique, primaryKey, index } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { documents } from './documents';
import { collections } from './collections';

export const tags = pgTable(
	'tags',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		name: text('name').notNull(),
		/** Optional UI color `#rrggbb` (lowercase recommended). */
		color: text('color'),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		unique('tags_name_team_id_unique').on(t.name, t.teamId),
		index('tags_team_id_idx').on(t.teamId),
	]
);

export const documentTags = pgTable(
	'document_tags',
	{
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		tagId: uuid('tag_id')
			.notNull()
			.references(() => tags.id, { onDelete: 'cascade' }),
	},
	(t) => [primaryKey({ columns: [t.documentId, t.tagId] })]
);

export const collectionTags = pgTable(
	'collection_tags',
	{
		collectionId: uuid('collection_id')
			.notNull()
			.references(() => collections.id, { onDelete: 'cascade' }),
		tagId: uuid('tag_id')
			.notNull()
			.references(() => tags.id, { onDelete: 'cascade' }),
	},
	(t) => [primaryKey({ columns: [t.collectionId, t.tagId] })]
);
