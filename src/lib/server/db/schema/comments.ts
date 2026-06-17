import { pgTable, uuid, text, timestamp, index, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { documents } from './documents';

export const comments = pgTable(
	'comments',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		createdById: uuid('created_by_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		parentCommentId: uuid('parent_comment_id').references((): AnyPgColumn => comments.id, {
			onDelete: 'cascade',
		}),
		content: text('content').notNull(),
		resolvedAt: timestamp('resolved_at', { withTimezone: true }),
		resolvedById: uuid('resolved_by_id').references(() => users.id, { onDelete: 'set null' }),
		// F-05-003: tombstone timestamp. Set on root comments that have replies
		// when their author requests deletion — preserves the replies authored
		// by other users. Leaf comments are still hard-deleted.
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('comments_document_idx').on(t.documentId),
		index('comments_parent_idx').on(t.parentCommentId),
		index('comments_created_by_idx').on(t.createdById),
	]
);

export type Comment = typeof comments.$inferSelect;
export type NewComment = typeof comments.$inferInsert;
