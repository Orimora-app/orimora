import { pgTable, text, timestamp, uuid, index, integer, boolean } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';

export const collections = pgTable(
	'collections',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		name: text('name').notNull(),
		description: text('description'),
		icon: text('icon'),
		color: text('color'),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		sortOrder: integer('sort_order').notNull().default(0),
		isRestricted: boolean('is_restricted').notNull().default(false),
		/** Documents of this collection are not rated (maintenance state "unrated"). */
		maintenanceExempt: boolean('maintenance_exempt').notNull().default(false),
		archivedAt: timestamp('archived_at', { withTimezone: true }),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('collections_team_id_idx').on(t.teamId)]
);
