import {
	pgTable,
	uuid,
	text,
	integer,
	boolean,
	timestamp,
	index,
	jsonb,
} from 'drizzle-orm/pg-core';
import { webhooks } from './webhooks';
import { teams } from './teams';

export const webhookDeliveries = pgTable(
	'webhook_deliveries',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		// F-05-002: nullable + SET NULL preserves delivery history when the
		// parent webhook is hard-deleted. Tenant scope is maintained via teamId.
		webhookId: uuid('webhook_id').references(() => webhooks.id, { onDelete: 'set null' }),
		// F-05-002: workspace owning this delivery. Always set on insert from
		// the parent webhook so orphans stay tenant-scoped after webhook deletes.
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		event: text('event').notNull(),
		url: text('url').notNull(),
		requestBody: text('request_body').notNull(),
		/** Request headers (for debugging) — real jsonb object (F-05-016). */
		requestHeaders: jsonb('request_headers').$type<Record<string, string>>(),
		responseStatus: integer('response_status'),
		responseBody: text('response_body'),
		/** Response headers (for debugging) — real jsonb object (F-05-016). */
		responseHeaders: jsonb('response_headers').$type<Record<string, string>>(),
		durationMs: integer('duration_ms'),
		success: boolean('success').notNull().default(false),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('webhook_deliveries_webhook_idx').on(t.webhookId),
		index('webhook_deliveries_team_idx').on(t.teamId),
		index('webhook_deliveries_created_idx').on(t.createdAt),
	]
);

export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
