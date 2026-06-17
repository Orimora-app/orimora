import {
	pgTable,
	uuid,
	text,
	timestamp,
	boolean,
	integer,
	index,
	unique,
} from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { documents } from './documents';

/**
 * "Senden an" (Mechanik B, internal/backlog/design-send-to.md): document-based push to
 * scopeless endpoints (general webhook / n8n). Deliberately independent of the
 * publishing-channels tables — the replacement must not depend on what it replaces.
 * Built on the surviving neutral primitives (safeOutboundFetch, signPayload,
 * encrypt/decrypt, event bus).
 */

/** How a delivery was triggered. */
export const PUSH_DELIVERY_TRIGGERS = ['manual', 'auto_publish'] as const;
export type PushDeliveryTrigger = (typeof PUSH_DELIVERY_TRIGGERS)[number];

/** Delivery lifecycle status. */
export const PUSH_DELIVERY_STATUSES = ['pending', 'success', 'failed'] as const;
export type PushDeliveryStatus = (typeof PUSH_DELIVERY_STATUSES)[number];

/** A configured push destination: label + url + encrypted HMAC secret, NO scope. */
export const pushEndpoints = pgTable(
	'push_endpoints',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		label: text('label').notNull(),
		url: text('url').notNull(),
		/**
		 * AES-256-GCM ciphertext of the HMAC signing secret. Format
		 * `hex(iv):hex(authTag):hex(ciphertext)`, key `PUBLISHING_ENCRYPTION_KEY`.
		 * Never stored/returned/logged in plaintext. NULL = no secret set.
		 */
		secretEncrypted: text('secret_encrypted'),
		/** Auto-paused (false) when the failure rate in the window exceeds the threshold. */
		enabled: boolean('enabled').notNull().default(true),
		lastDispatchedAt: timestamp('last_dispatched_at', { withTimezone: true }),
		lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
		lastErrorMessage: text('last_error_message'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('push_endpoints_team_idx').on(t.teamId),
		unique('push_endpoints_team_label_uq').on(t.teamId, t.label),
	]
);

/**
 * Document-level "auto-on-publish" opt-in: a (document, endpoint) pair that fires
 * on every `document.published` event for that document.
 */
export const pushAutoSends = pgTable(
	'push_auto_sends',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id')
			.notNull()
			.references(() => documents.id, { onDelete: 'cascade' }),
		endpointId: uuid('endpoint_id')
			.notNull()
			.references(() => pushEndpoints.id, { onDelete: 'cascade' }),
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('push_auto_sends_team_idx').on(t.teamId),
		index('push_auto_sends_document_idx').on(t.documentId),
		index('push_auto_sends_endpoint_idx').on(t.endpointId),
		unique('push_auto_sends_document_endpoint_uq').on(t.documentId, t.endpointId),
	]
);

/** Delivery history + the rolling window for auto-pause analysis. */
export const pushDeliveries = pgTable(
	'push_deliveries',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		endpointId: uuid('endpoint_id').references(() => pushEndpoints.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id').references(() => documents.id, { onDelete: 'set null' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		trigger: text('trigger').$type<PushDeliveryTrigger>().notNull(),
		status: text('status').$type<PushDeliveryStatus>().notNull(),
		httpStatus: integer('http_status'),
		attempt: integer('attempt').notNull().default(1),
		durationMs: integer('duration_ms'),
		errorMessage: text('error_message'),
		deliveredAt: timestamp('delivered_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('push_deliveries_endpoint_idx').on(t.endpointId),
		index('push_deliveries_team_idx').on(t.teamId),
		index('push_deliveries_endpoint_created_idx').on(t.endpointId, t.createdAt),
	]
);

export type PushEndpoint = typeof pushEndpoints.$inferSelect;
export type PushAutoSend = typeof pushAutoSends.$inferSelect;
export type PushDelivery = typeof pushDeliveries.$inferSelect;
