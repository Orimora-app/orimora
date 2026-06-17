import { pgTable, uuid, timestamp, pgEnum, index, uniqueIndex, check } from 'drizzle-orm/pg-core';
import { sql, isNotNull } from 'drizzle-orm';
import { teams } from './teams';
import { users } from './users';
import { groups } from './groups';
import { collections } from './collections';
import { documents } from './documents';
import { tags } from './tags';

export const permissionLevelEnum = pgEnum('permission_level', ['read_only', 'read_write', 'admin']);

export const collectionPermissions = pgTable(
	'collection_permissions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		collectionId: uuid('collection_id')
			.notNull()
			.references(() => collections.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
		groupId: uuid('group_id').references(() => groups.id, { onDelete: 'cascade' }),
		permission: permissionLevelEnum('permission').notNull().default('read_write'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('collection_perm_collection_idx').on(t.collectionId),
		index('collection_perm_user_idx').on(t.userId),
		index('collection_perm_group_idx').on(t.groupId),
		uniqueIndex('collection_perm_user_unique')
			.on(t.collectionId, t.userId)
			.where(isNotNull(t.userId)),
		uniqueIndex('collection_perm_group_unique')
			.on(t.collectionId, t.groupId)
			.where(isNotNull(t.groupId)),
		check(
			'collection_perm_target_chk',
			sql`(${t.userId} IS NOT NULL AND ${t.groupId} IS NULL) OR (${t.userId} IS NULL AND ${t.groupId} IS NOT NULL)`
		),
	]
);

export const documentPermissions = pgTable(
	'document_permissions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
		groupId: uuid('group_id').references(() => groups.id, { onDelete: 'cascade' }),
		permission: permissionLevelEnum('permission').notNull().default('read_write'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('document_perm_document_idx').on(t.documentId),
		index('document_perm_user_idx').on(t.userId),
		index('document_perm_group_idx').on(t.groupId),
		uniqueIndex('document_perm_user_unique')
			.on(t.documentId, t.userId)
			.where(isNotNull(t.userId)),
		uniqueIndex('document_perm_group_unique')
			.on(t.documentId, t.groupId)
			.where(isNotNull(t.groupId)),
		check(
			'document_perm_target_chk',
			sql`(${t.userId} IS NOT NULL AND ${t.groupId} IS NULL) OR (${t.userId} IS NULL AND ${t.groupId} IS NOT NULL)`
		),
	]
);

/**
 * Per-tag ACL. When no row exists for a tag, access is governed purely by
 * the caller's `tag.use` capability. When rows exist, the user must have an
 * explicit entry (direct or via group) with at least `read_write` to assign/
 * remove the tag on documents.
 */
export const tagPermissions = pgTable(
	'tag_permissions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		tagId: uuid('tag_id')
			.notNull()
			.references(() => tags.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
		groupId: uuid('group_id').references(() => groups.id, { onDelete: 'cascade' }),
		permission: permissionLevelEnum('permission').notNull().default('read_write'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('tag_perm_tag_idx').on(t.tagId),
		index('tag_perm_user_idx').on(t.userId),
		index('tag_perm_group_idx').on(t.groupId),
		uniqueIndex('tag_perm_user_unique').on(t.tagId, t.userId).where(isNotNull(t.userId)),
		uniqueIndex('tag_perm_group_unique').on(t.tagId, t.groupId).where(isNotNull(t.groupId)),
		check(
			'tag_perm_target_chk',
			sql`(${t.userId} IS NOT NULL AND ${t.groupId} IS NULL) OR (${t.userId} IS NULL AND ${t.groupId} IS NOT NULL)`
		),
	]
);

export type CollectionPermission = typeof collectionPermissions.$inferSelect;
export type DocumentPermission = typeof documentPermissions.$inferSelect;
export type TagPermission = typeof tagPermissions.$inferSelect;
export type PermissionLevel = 'read_only' | 'read_write' | 'admin';
