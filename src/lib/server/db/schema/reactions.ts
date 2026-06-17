import { pgTable, uuid, text, timestamp, index, unique } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { comments } from './comments';

export const reactions = pgTable(
	'reactions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		commentId: uuid('comment_id').references(() => comments.id, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		emoji: text('emoji').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('reactions_comment_idx').on(t.commentId),
		unique('reactions_unique_per_user').on(t.commentId, t.userId, t.emoji),
	]
);

export type Reaction = typeof reactions.$inferSelect;
