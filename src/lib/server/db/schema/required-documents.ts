import {
	pgTable,
	uuid,
	text,
	timestamp,
	unique,
	index,
	primaryKey,
	check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { documents } from './documents';
import { teams } from './teams';
import { users } from './users';
import { groups } from './groups';

/**
 * Admin marks a document as required reading.
 * scope determines who must read it: the whole team, a specific group, or a role.
 */
export const requiredDocuments = pgTable(
	'required_documents',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		// F-05-010: NOT NULL conflicted with ON DELETE SET NULL (DB would throw a
		// constraint violation when the creator's account is deleted). Nullable now.
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		/**
		 * 'team' = everyone in the team | 'group' = the groups in
		 * `required_document_groups`. (`'role'` is removed as of Option A — roles
		 * are modelled via the system groups Admins/Editors/Members/Viewers.)
		 */
		scope: text('scope').notNull().default('team'),
		/**
		 * @deprecated Single-group target — superseded by the `required_document_groups`
		 * join table (multi-group). Kept nullable for backward compatibility; dropped
		 * in a later migration once no code reads it.
		 */
		scopeGroupId: uuid('scope_group_id').references(() => groups.id, { onDelete: 'set null' }),
		/**
		 * @deprecated Legacy role target (Option A removed role-scope). Kept until the
		 * column is dropped in a later migration.
		 */
		scopeRole: text('scope_role'),
		/** Optional deadline */
		dueDate: timestamp('due_date', { withTimezone: true }),
		/** Optional admin note shown to users */
		note: text('note'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		unique('required_documents_team_doc_unique').on(t.teamId, t.documentId),
		index('required_documents_team_idx').on(t.teamId),
		// F-05-015: restrict scope to the two valid values ('role' was removed in
		// Option A; targets live in `required_document_groups`). A pgEnum would be
		// heavier and harder to extend — a value CHECK gives the same guarantee
		// against invalid strings from manual SQL or a buggy write.
		check('required_documents_scope_check', sql`${t.scope} IN ('team', 'group')`),
	]
);

export type RequiredDocument = typeof requiredDocuments.$inferSelect;
export type NewRequiredDocument = typeof requiredDocuments.$inferInsert;

/**
 * Target groups for a required document when `scope='group'` (Option A, multi-group).
 * A document can be required reading for several groups at once (e.g. Marketing +
 * Sales). Replaces the single `required_documents.scope_group_id`.
 */
export const requiredDocumentGroups = pgTable(
	'required_document_groups',
	{
		requiredDocumentId: uuid('required_document_id')
			.notNull()
			.references(() => requiredDocuments.id, { onDelete: 'cascade' }),
		groupId: uuid('group_id')
			.notNull()
			.references(() => groups.id, { onDelete: 'cascade' }),
	},
	(t) => [
		primaryKey({ columns: [t.requiredDocumentId, t.groupId] }),
		index('required_document_groups_group_idx').on(t.groupId),
	]
);

export type RequiredDocumentGroup = typeof requiredDocumentGroups.$inferSelect;

/**
 * Tracks when a user marks a required document as completed ("Gelesen & verstanden").
 */
export const requiredDocumentCompletions = pgTable(
	'required_document_completions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		requiredDocumentId: uuid('required_document_id')
			.notNull()
			.references(() => requiredDocuments.id, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		completedAt: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		unique('req_doc_completions_user_unique').on(t.requiredDocumentId, t.userId),
		index('req_doc_completions_req_doc_idx').on(t.requiredDocumentId),
		index('req_doc_completions_user_idx').on(t.userId),
	]
);

export type RequiredDocumentCompletion = typeof requiredDocumentCompletions.$inferSelect;
