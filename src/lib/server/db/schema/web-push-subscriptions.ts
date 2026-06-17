import { pgTable, uuid, text, timestamp, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { users } from './users';

/**
 * Web Push subscriptions — one row per registered browser. The `endpoint`
 * URL is globally unique (issued by the push service); `p256dh` + `auth`
 * are the public-key material the server needs to encrypt push payloads
 * (RFC 8291). Stored values are NOT secret; the user identity is
 * established via `userId` only.
 *
 * Lifecycle:
 *  - INSERT on subscribe (browser → /api/notifications.web-push.subscribe)
 *  - UPDATE last_used_at after every successful sendNotification()
 *  - UPDATE last_error_* on transient failures (5xx)
 *  - DELETE on permanent failures (404 / 410 Gone) or user-triggered unsubscribe
 */
export const webPushSubscriptions = pgTable(
	'web_push_subscriptions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		endpoint: text('endpoint').notNull(),
		p256dh: text('p256dh').notNull(),
		auth: text('auth').notNull(),
		userAgent: text('user_agent'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
		lastErrorMessage: text('last_error_message'),
	},
	(t) => [
		uniqueIndex('web_push_subscriptions_endpoint_uniq').on(t.endpoint),
		index('web_push_subscriptions_user_idx').on(t.userId),
	]
);

export type WebPushSubscription = typeof webPushSubscriptions.$inferSelect;
export type NewWebPushSubscription = typeof webPushSubscriptions.$inferInsert;
