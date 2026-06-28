import { pgTable, uuid, timestamp, pgEnum, index } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';
import { apiKeys } from './api-keys';

/**
 * Lifecycle of an API-key ownership transfer (E7). `pending` is the only state
 * that changes nothing on the key itself; ownership moves only on `accepted`.
 */
export const API_KEY_OWNERSHIP_TRANSFER_STATUSES = [
	'pending',
	'accepted',
	'cancelled',
	'expired',
] as const;
export type ApiKeyOwnershipTransferStatus = (typeof API_KEY_OWNERSHIP_TRANSFER_STATUSES)[number];

export const apiKeyOwnershipTransferStatusEnum = pgEnum(
	'api_key_ownership_transfer_status',
	API_KEY_OWNERSHIP_TRANSFER_STATUSES
);

/**
 * Double-opt-in handover of a key's owner-binding (E7, see
 * `audit/2026-06-28-apikey-ownership-transfer-design.md`). A transfer re-points
 * `api_keys.user_id` (the key's capability source) to another team member after
 * the recipient explicitly accepts. Own table (not a column on the key) for an
 * auditable history of every handover.
 */
export const apiKeyOwnershipTransfers = pgTable(
	'api_key_ownership_transfers',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		apiKeyId: uuid('api_key_id')
			.notNull()
			.references(() => apiKeys.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		/** Current owner at initiation time (informational; FK kept loose for erasure). */
		fromUserId: uuid('from_user_id').references(() => users.id, { onDelete: 'set null' }),
		/** Proposed new owner — must accept before anything changes. */
		toUserId: uuid('to_user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		/** Who initiated (owner or team admin); loose FK for erasure. */
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		status: apiKeyOwnershipTransferStatusEnum('status').notNull().default('pending'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		respondedAt: timestamp('responded_at', { withTimezone: true }),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
	},
	(t) => [
		index('akot_key_idx').on(t.apiKeyId),
		index('akot_to_user_idx').on(t.toUserId),
		index('akot_team_idx').on(t.teamId),
		// NOTE: a PARTIAL unique index `akot_one_pending_per_key ON (api_key_id)
		// WHERE status = 'pending'` enforces "at most one pending transfer per key"
		// as the hard backstop. It is applied via migration 0094 because Drizzle
		// cannot express the WHERE predicate natively (same pattern as the
		// revoked_at partial index on api_keys, F-05-019). The service also guards
		// it inside the initiate transaction.
	]
);

export type ApiKeyOwnershipTransfer = typeof apiKeyOwnershipTransfers.$inferSelect;
