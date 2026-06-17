import { pgTable, uuid, text, timestamp, index, unique } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { documents } from './documents';
import { collections } from './collections';

export const subscriptions = pgTable(
	'subscriptions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id').references(() => documents.id, { onDelete: 'cascade' }),
		collectionId: uuid('collection_id').references(() => collections.id, {
			onDelete: 'cascade',
		}),
		event: text('event').notNull().default('all'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('subscriptions_user_idx').on(t.userId),
		index('subscriptions_document_idx').on(t.documentId),
		unique('subscriptions_unique').on(t.userId, t.documentId, t.collectionId, t.event),
	]
);

export type Subscription = typeof subscriptions.$inferSelect;
