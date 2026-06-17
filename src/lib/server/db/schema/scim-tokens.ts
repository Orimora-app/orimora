import { pgTable, uuid, text, timestamp, index } from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';

/**
 * Per-team SCIM 2.0 provisioning bearer token (E2.3).
 *
 * Authenticates an external IdP's SCIM client to provision Users/Groups into one
 * team. Mirrors `api_keys`: only the HMAC-SHA256 hash is stored, the raw token
 * (`scim_<64 hex>`) is shown once, `revoked_at` soft-revokes. Unlike API keys
 * there is no per-user binding — the token acts for the whole team.
 */
export const scimTokens = pgTable(
	'scim_tokens',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		/** Human-readable label, e.g. "Entra provisioning". */
		name: text('name').notNull(),
		/**
		 * A3-L-5: the admin who created the token. SET NULL on that admin's deletion
		 * (the token survives — it is team-scoped). Recorded so off-boarding can
		 * audit/rotate tokens a departing admin created.
		 */
		createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
		/** HMAC-SHA256(config.scimTokenSecret) of the raw token. */
		tokenHash: text('token_hash').notNull().unique(),
		/** First 10 chars of the raw token for display, e.g. "scim_abc12". */
		tokenPrefix: text('token_prefix').notNull(),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('scim_tokens_team_idx').on(t.teamId)]
);

export type ScimToken = typeof scimTokens.$inferSelect;
