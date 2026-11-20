import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';

export const sessions = pgTable(
	'sessions',
	{
		id: text('id').primaryKey(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		/**
		 * Updated by `validateSession` on each authenticated request, throttled
		 * SQL-side via `WHERE last_activity_at < NOW() - interval '5 min'` to
		 * avoid hot-spotting the row. Drives the idle-timeout check (F-01-006,
		 * `security.mdc` S-02 — default 7 days idle, configurable via
		 * `SESSION_IDLE_TIMEOUT_DAYS`).
		 */
		lastActivityAt: timestamp('last_activity_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
		/**
		 * How this session was authenticated: 'magic_link' | 'sso' | 'passkey'.
		 * Drives the team-enforced-MFA gate (SSO logins are exempt, §3 of
		 * `internal/team-enforced-mfa-design.md`). Null for sessions created
		 * before migration 0073 — treated as non-SSO.
		 */
		authMethod: text('auth_method'),
	},
	(t) => ({
		// Speeds up the cleanup cron (`WHERE last_activity_at < NOW() - interval ?`)
		// once the table grows past a few thousand rows. Plain B-tree is fine — the
		// cron does range-scans, never equality lookups, on this column.
		lastActivityAtIdx: index('sessions_last_activity_at_idx').on(t.lastActivityAt),
	})
);

export const magicLinkTokens = pgTable('magic_link_tokens', {
	id: uuid('id').primaryKey().defaultRandom(),
	email: text('email').notNull(),
	tokenHash: text('token_hash').notNull().unique(),
	expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
	usedAt: timestamp('used_at', { withTimezone: true }),
	/** `'operator'` for a link from `scripts/login-link.mjs`; null when requested by mail. */
	issuedBy: text('issued_by'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type Session = typeof sessions.$inferSelect;
export type MagicLinkToken = typeof magicLinkTokens.$inferSelect;
