import { pgTable, timestamp, uuid, unique, index } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { documents } from './documents';

export const stars = pgTable(
	'stars',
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
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		unique('stars_user_document_unique').on(t.userId, t.documentId),
		index('stars_user_id_idx').on(t.userId),
		index('stars_team_id_idx').on(t.teamId),
	]
);
