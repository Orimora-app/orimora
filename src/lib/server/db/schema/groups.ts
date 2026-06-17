import {
	pgTable,
	uuid,
	text,
	boolean,
	timestamp,
	primaryKey,
	index,
	check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { CAPABILITIES } from '../../policies/capabilities';
import { teams } from './teams';
import { users } from './users';

export const groups = pgTable(
	'groups',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		description: text('description'),
		/** UI accent colour as `#rrggbb` — shown on group badges. */
		color: text('color'),
		/**
		 * System groups (Admins, Editors, Members, Viewers) are auto-created per
		 * team and cannot be deleted. Their capabilities can be edited, except for
		 * the "Admins" group which always holds all capabilities.
		 */
		isSystem: boolean('is_system').notNull().default(false),
		/**
		 * SCIM `externalId` — the IdP's stable handle for this group (E2.3).
		 * Null for non-SCIM groups. Unique per team (partial index in migration).
		 */
		externalId: text('external_id'),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('groups_team_idx').on(t.teamId)]
);

export const groupMemberships = pgTable(
	'group_memberships',
	{
		groupId: uuid('group_id')
			.notNull()
			.references(() => groups.id, { onDelete: 'cascade' }),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.groupId, t.userId] }),
		index('group_memberships_user_idx').on(t.userId),
	]
);

/**
 * Associates a capability string (from the CAPABILITIES registry) with a group.
 * The effective capabilities for a user are the union of all capabilities from
 * all groups the user belongs to.
 */
export const groupCapabilities = pgTable(
	'group_capabilities',
	{
		groupId: uuid('group_id')
			.notNull()
			.references(() => groups.id, { onDelete: 'cascade' }),
		capability: text('capability').notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.groupId, t.capability] }),
		index('group_capabilities_group_idx').on(t.groupId),
		// F-05-014: only known capabilities may be stored. Derived from the
		// CAPABILITIES registry so the declarative schema stays in lockstep with
		// the code; the matching DB constraint is added by migration 0066. A CHECK
		// (vs pgEnum) keeps the list extensible for future plugin capabilities.
		check(
			'group_capabilities_capability_check',
			sql`${t.capability} in (${sql.join(
				CAPABILITIES.map((c) => sql`${c}`),
				sql`, `
			)})`
		),
	]
);

export type Group = typeof groups.$inferSelect;
export type NewGroup = typeof groups.$inferInsert;
export type GroupMembership = typeof groupMemberships.$inferSelect;
export type GroupCapability = typeof groupCapabilities.$inferSelect;
