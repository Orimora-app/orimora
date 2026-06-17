import { pgTable, uuid, text, timestamp, boolean, index, jsonb } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';

/**
 * All event types that can trigger a webhook delivery.
 *
 * `notification.created` fires once per in-app notification (per recipient
 * user), AFTER the row is persisted and BEFORE/independent of the email +
 * web-push fan-out. Designed as a bridge for external automation tools
 * (n8n, Zapier, Make) that want to route per-user notifications to Slack,
 * Telegram, etc. without us implementing each channel natively.
 *
 * Volume warning: a single team comment thread can produce one event per
 * subscribed user — filter by `payload.model.type` and `payload.model.userId`
 * in the consumer to avoid spam.
 */
export const WEBHOOK_EVENTS = [
	'document.created',
	'document.updated',
	'document.deleted',
	'document.published',
	'collection.created',
	'collection.updated',
	'collection.deleted',
	'notification.created',
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const webhooks = pgTable(
	'webhooks',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		name: text('name').notNull(),
		url: text('url').notNull(),
		/**
		 * F-05-009 DEPRECATED: plain-text HMAC secret. Kept transiently for
		 * legacy rows; new writes set this to NULL and store the ciphertext
		 * in `secretEncrypted`. Will be removed in a follow-up migration.
		 */
		secret: text('secret'),
		/**
		 * F-05-009: AES-256-GCM ciphertext of the HMAC signing secret.
		 * Format `hex(iv):hex(authTag):hex(ciphertext)`. Key:
		 * `PUBLISHING_ENCRYPTION_KEY`. NULL only on legacy rows pre-rotation.
		 */
		secretEncrypted: text('secret_encrypted'),
		/** Subscribed event types (`'*'` = all) — real jsonb array (F-05-016). */
		events: jsonb('events').$type<(WebhookEvent | '*')[]>().notNull().default([]),
		enabled: boolean('enabled').notNull().default(true),
		lastDeliveryAt: timestamp('last_delivery_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('webhooks_team_idx').on(t.teamId)]
);

export type Webhook = typeof webhooks.$inferSelect;
