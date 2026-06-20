import { pgTable, uuid, text, boolean, timestamp, index, pgEnum, jsonb } from 'drizzle-orm/pg-core';
import { users } from './users';
import { teams } from './teams';

export const notificationTypeEnum = pgEnum('notification_type', [
	'document_updated',
	'document_published',
	'document_mentioned',
	'collection_updated',
	'invite_accepted',
	'member_joined',
	'required_document_assigned',
	'comment_new',
	'comment_reply',
	'badge_earned',
	'level_up',
	'streak_milestone',
]);

export type NotificationType = (typeof notificationTypeEnum.enumValues)[number];

export const notifications = pgTable(
	'notifications',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		type: notificationTypeEnum('type').notNull(),
		/** Linked entity – e.g. document id, collection id */
		entityId: uuid('entity_id'),
		entityType: text('entity_type'),
		/** Actor who triggered the notification (may be null for system events) */
		actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
		/** Human-readable body shown in the bell feed */
		body: text('body').notNull(),
		/** Deep-link URL within the app */
		url: text('url'),
		read: boolean('read').notNull().default(false),
		emailSent: boolean('email_sent').notNull().default(false),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('notifications_user_idx').on(t.userId),
		index('notifications_team_idx').on(t.teamId),
		index('notifications_read_idx').on(t.userId, t.read),
	]
);

export type Notification = typeof notifications.$inferSelect;

/** Per-user notification preferences (one row per user) */
export const notificationPreferences = pgTable('notification_preferences', {
	userId: uuid('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	/** Receive in-app bell notifications */
	inApp: boolean('in_app').notNull().default(true),
	/** Receive email notifications */
	email: boolean('email').notNull().default(true),
	/** Receive web-push notifications (F-21-009 — own channel, independent of in-app). */
	webPush: boolean('web_push').notNull().default(true),
	/** Types to suppress — a real `jsonb` array of NotificationType (F-21-004). */
	mutedTypes: jsonb('muted_types').$type<NotificationType[]>().notNull().default([]),
	/**
	 * Per-type × per-channel preference overrides (N-1..N-5). Sparse: only cells
	 * deviating from DEFAULT_NOTIFICATION_MATRIX are stored; resolve via
	 * `services/notification-defaults.ts`. Single source of truth for channel
	 * routing; the flat `in_app/email/web_push/muted_types` columns above are
	 * legacy and dropped in phase 4. Structural type here to avoid a schema→service
	 * import cycle (mirrors `ChannelOverrides`).
	 */
	channels: jsonb('channels')
		.$type<
			Partial<
				Record<
					NotificationType,
					Partial<{ inApp: boolean; email: boolean; webPush: boolean }>
				>
			>
		>()
		.notNull()
		.default({}),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type NotificationPreference = typeof notificationPreferences.$inferSelect;
