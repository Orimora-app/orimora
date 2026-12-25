import {
	bigint,
	boolean,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uuid,
} from 'drizzle-orm/pg-core';

export const teams = pgTable('teams', {
	id: uuid('id').primaryKey().defaultRandom(),
	name: text('name').notNull(),
	slug: text('slug').notNull().unique(),
	/**
	 * Optional default collection for quick-create flows (e.g. command palette).
	 * FK enforced in DB migration; must belong to this team.
	 */
	defaultCollectionId: uuid('default_collection_id'),
	/** When false, no points/badges are awarded for any team member. */
	gamificationEnabled: boolean('gamification_enabled').notNull().default(true),
	/**
	 * Optional point expiry window in days. NULL = points never expire.
	 * When set, point events older than N days are excluded from XP totals,
	 * leaderboards and `total_points` badge evaluation. Streaks, count-based
	 * badge progress and already-earned badges are NOT affected.
	 */
	gamificationPointsExpiryDays: integer('gamification_points_expiry_days'),
	/**
	 * After how many days a document's confirmation counts as outdated, unless
	 * the document or its collection says otherwise. 30 to 730, enforced by a
	 * CHECK constraint (`MAINTENANCE_HORIZON_*` in `#lib/maintenance-state.ts`).
	 */
	maintenanceHorizonDays: integer('maintenance_horizon_days').notNull().default(180),
	/**
	 * Brain collections used by the MCP `quick_capture` and `journal_append`
	 * tools (see docs/karpathy-brain). Nullable — if unset, the tools refuse
	 * with a helpful error rather than guessing a target.
	 *
	 * FK on the SQL side uses ON DELETE SET NULL so a deleted collection
	 * just disables the corresponding shortcut tool.
	 */
	inboxCollectionId: uuid('inbox_collection_id'),
	journalCollectionId: uuid('journal_collection_id'),
	/** When true, the MCP HTTP endpoint (/api/mcp) is accessible for this team's API keys. */
	mcpEnabled: boolean('mcp_enabled').notNull().default(false),
	/**
	 * Team-enforced MFA (hard gate). When true, every member must hold a strong
	 * second factor (TOTP or passkey) before using the app — except SSO logins,
	 * which delegate MFA to the IdP. See `services/mfa-enforcement.ts`.
	 */
	enforceMfa: boolean('enforce_mfa').notNull().default(false),
	/**
	 * Comma-separated list of allowed email domains (e.g. "acme.com,acme.org").
	 * When non-empty, only emails matching these domains can be invited or sign up.
	 * Empty/null = open team.
	 */
	allowedDomains: text('allowed_domains'),
	/** Team-wide preferences (default doc width, branding, etc.). */
	preferences: jsonb('preferences').$type<Record<string, unknown>>().notNull().default({}),
	/**
	 * Hard storage quota in bytes. NULL ⇒ DEFAULT_TEAM_STORAGE_QUOTA_BYTES
	 * from env applies. The cap is enforced at every file-write pathway
	 * (`attachments.upload`, `users.uploadAvatar`, `teams.uploadLogo`)
	 * via `assertCanUpload`. Editable by system admins only.
	 */
	storageQuotaBytes: bigint('storage_quota_bytes', { mode: 'number' }),
	/**
	 * Back-reference to the storage_objects row representing the current
	 * team logo. SET NULL on storage-row deletion (FK lives in the SQL
	 * migration only — schema-side avoidance of the circular import
	 * `teams ↔ storage_objects`). `preferences.logoUrl` remains the
	 * read-path source-of-truth; this column exists so byte-lookups don't
	 * need a URL-string round-trip.
	 */
	logoStorageObjectId: uuid('logo_storage_object_id'),
	/**
	 * OWN-1: the team's protected owner — the one principal that cannot be
	 * suspended, demoted or removed by anyone except via an explicit ownership
	 * transfer (`services/team-ownership.ts`). Deliberately distinct from
	 * `users.isSystemAdmin` (capability bypass for lockout recovery): owner =
	 * protection-from-removal, isSystemAdmin = power. FK lives in the SQL
	 * migration only (schema-side avoidance of the circular import
	 * `teams ↔ users`); ON DELETE SET NULL is a backstop — the neutralisation
	 * guard blocks deleting the owner before transfer anyway.
	 */
	ownerUserId: uuid('owner_user_id'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type Team = typeof teams.$inferSelect;
export type NewTeam = typeof teams.$inferInsert;
