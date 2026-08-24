import {
	pgTable,
	text,
	timestamp,
	uuid,
	jsonb,
	integer,
	doublePrecision,
	boolean,
	index,
	type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { collections } from './collections';

export const documents = pgTable(
	'documents',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		title: text('title').notNull().default('Untitled'),
		emoji: text('emoji'),
		content: jsonb('content'),
		text: text('text').default(''),
		collectionId: uuid('collection_id').references(() => collections.id, {
			onDelete: 'set null',
		}),
		parentDocumentId: uuid('parent_document_id').references((): AnyPgColumn => documents.id, {
			onDelete: 'set null',
		}),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		lastModifiedById: uuid('last_modified_by_id').references(() => users.id, {
			onDelete: 'set null',
		}),
		publishedAt: timestamp('published_at', { withTimezone: true }),
		archivedAt: timestamp('archived_at', { withTimezone: true }),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		revision: integer('revision').notNull().default(0),
		/**
		 * MCP-C: counts EVERY body change, including collaborative editor writes
		 * (bumped in `persistContent`, the single content writer). `revision`
		 * above deliberately ignores the collab mirror, so it cannot serve as an
		 * optimistic-locking token for external writers — this can.
		 */
		bodyVersion: integer('body_version').notNull().default(0),
		sortOrder: doublePrecision('sort_order').notNull().default(0),
		fullWidth: boolean('full_width').notNull().default(false),
		/** Human-readable collaborative ID, e.g. DOC-42. Unique per team. */
		collaborativeId: text('collaborative_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('documents_team_id_idx').on(t.teamId),
		index('documents_collection_id_idx').on(t.collectionId),
		index('documents_parent_document_id_idx').on(t.parentDocumentId),
		index('documents_deleted_at_idx').on(t.deletedAt),
		index('documents_archived_at_idx').on(t.archivedAt),
		// Backs the MCP `list_documents_updated_since` sync query
		// (`WHERE team_id = ? AND updated_at > ? ORDER BY updated_at DESC`).
		index('documents_team_updated_idx').on(t.teamId, t.updatedAt),
	]
);
