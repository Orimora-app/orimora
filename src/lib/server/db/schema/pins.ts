import { pgTable, timestamp, uuid, uniqueIndex } from 'drizzle-orm/pg-core';
import { users } from './users';
import { documents } from './documents';
import { collections } from './collections';
import { teams } from './teams';

/**
 * User-level pins: a user can pin any document to the top of their sidebar.
 * One row per (userId, documentId) – no duplicates.
 */
export const pins = pgTable(
	'pins',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		/** Optional: scope pin to a collection for reordering */
		collectionId: uuid('collection_id').references(() => collections.id, {
			onDelete: 'cascade',
		}),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [uniqueIndex('pins_user_document_unique').on(t.userId, t.documentId)]
);

export type PinType = 'document';
export type PinTarget = { type: PinType; id: string; title: string; emoji: string | null };

// Convenience: helper type used in the API layer
export const PIN_TYPES: readonly PinType[] = ['document'] as const;
