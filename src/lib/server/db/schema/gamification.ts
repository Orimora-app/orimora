import {
	pgTable,
	text,
	timestamp,
	uuid,
	integer,
	unique,
	index,
	boolean,
} from 'drizzle-orm/pg-core';
import { teams } from './teams';
import { users } from './users';

// ─── Badge definitions ────────────────────────────────────────────────────────

/**
 * Badge catalog — **intentionally GLOBAL (no `team_id`)**.
 *
 * Orimora is a single-tenant product today. Badges are operator-curated
 * editorial content (visual + textual): one unified catalog applies to every
 * team in the deployment. Award-events (`user_badges`) ARE team-scoped, only
 * the definition is shared.
 *
 * **Multi-Tenant warning**: if the roadmap ever shifts to multi-tenant SaaS
 * (one codebase, isolated operator teams), this table MUST gain a `team_id`
 * column before any tenant goes live — otherwise Team A can mutate Team B's
 * badge catalog via `gamification.upsertBadge` (P0 cross-tenant data leak).
 * See **ADR 0006 § 4 (Multi-Tenant Boundaries)** for the migration plan.
 *
 * Mutations are gated by the `settings.gamification` capability (typically
 * granted to System-Admins). Audit-events emit `badge.upsert` / `badge.delete`.
 */
export const badges = pgTable('badges', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	description: text('description').notNull(),
	emoji: text('emoji').notNull(),
	category: text('category').notNull().default('general'),
	bonusPoints: integer('bonus_points').notNull().default(0),
	/** How this badge is evaluated: 'count' | 'total_points' | 'streak' | 'manual' */
	conditionType: text('condition_type').notNull().default('manual'),
	/** For 'count': which action to count (e.g. 'document_created') */
	conditionEvent: text('condition_event'),
	/** Numeric threshold that must be met for automatic award */
	conditionThreshold: integer('condition_threshold').notNull().default(1),
	/**
	 * Not shown before it is earned: no entry in the badge overview, no progress.
	 * Set by the seed and by migrations only, not by the admin form.
	 */
	hidden: boolean('hidden').notNull().default(false),
});

// ─── Point rules (admin-editable, replaces hardcoded ACTION_POINTS) ──────────

/**
 * Point-award rules — **intentionally GLOBAL (no `team_id`)**.
 *
 * Game-mechanic tuning per action type ("document_created → 10 pts"). One
 * unified ruleset across the deployment so cross-team leaderboards remain
 * comparable. Award-events (`point_events`) ARE team-scoped.
 *
 * **Multi-Tenant warning**: identical risk profile to `badges` — see ADR 0006
 * § 4. If multi-tenancy lands, this table MUST gain `team_id` (PK becomes
 * composite `(team_id, action)`) before tenant onboarding.
 *
 * Mutations are gated by the `settings.gamification` capability. Audit-events
 * emit `point_rule.upsert` / `point_rule.delete`.
 */
export const pointRules = pgTable('point_rules', {
	action: text('action').primaryKey(),
	points: integer('points').notNull().default(0),
	/** Minutes between repeated awards for same user+action. 0 = no cooldown */
	cooldownMinutes: integer('cooldown_minutes').notNull().default(0),
	/** Max awards per user per day for this action. 0 = unlimited */
	maxPerDay: integer('max_per_day').notNull().default(0),
	description: text('description'),
});

// ─── Point events log ─────────────────────────────────────────────────────────

/**
 * Append-only log of every point award.
 * Total XP = SUM(points) WHERE userId = ?
 */
export const pointEvents = pgTable(
	'point_events',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		/** Machine-readable action type, e.g. "document_created" */
		action: text('action').notNull(),
		points: integer('points').notNull(),
		/** Optional reference to the related entity (document, collection, …) */
		entityId: uuid('entity_id'),
		entityType: text('entity_type'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index('point_events_user_id_idx').on(t.userId),
		index('point_events_team_id_idx').on(t.teamId),
		index('point_events_action_idx').on(t.action),
	]
);

// ─── Earned badges ────────────────────────────────────────────────────────────

export const userBadges = pgTable(
	'user_badges',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		teamId: uuid('team_id')
			.notNull()
			.references(() => teams.id, { onDelete: 'cascade' }),
		badgeId: text('badge_id')
			.notNull()
			.references(() => badges.id, { onDelete: 'cascade' }),
		earnedAt: timestamp('earned_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		/** Prevent duplicate non-repeatable badges */
		unique('user_badges_user_badge_unique').on(t.userId, t.badgeId),
		index('user_badges_user_id_idx').on(t.userId),
		index('user_badges_team_id_idx').on(t.teamId),
	]
);
