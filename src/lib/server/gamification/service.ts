import { eq, and, sum, count, desc, sql, gte, isNull, type SQL } from 'drizzle-orm';
import { pointEvents, userBadges, badges, users, teams, pointRules } from '$lib/server/db/schema';
import { DEFAULT_BADGES, DEFAULT_POINT_RULES, STREAK_BONUS_TIERS } from './badges';
import type { GamificationAction } from './actions';
import { logger } from '$lib/server/logger';
import { getErrorTracker } from '$lib/server/observability/error-tracker';
import { notify } from '$lib/server/services/notify';
import { xpToLevel, isStreakMilestone } from '$lib/shared/gamification-levels';
import { firstRowOrThrow, type DbOrTx as Db } from '$lib/server/db';
import { userRepository } from '$lib/server/repositories/userRepository';
import { teamRepository } from '$lib/server/repositories/teamRepository';
// ─── Team-config cache (TTL 60s) ─────────────────────────────────────────────
// Holds gamification flags that are queried on the hot path (awardPoints,
// leaderboards). Same TTL as the rule cache.

interface CachedTeamConfig {
	enabled: boolean;
	expiryDays: number | null;
	cachedAt: number;
}

const TEAM_CONFIG_TTL_MS = 60_000;
const teamConfigCache = new Map<string, CachedTeamConfig>();

async function getTeamConfig(db: Db, teamId: string): Promise<CachedTeamConfig> {
	const cached = teamConfigCache.get(teamId);
	const now = Date.now();
	if (cached && now - cached.cachedAt < TEAM_CONFIG_TTL_MS) return cached;

	const [row] = await db
		.select({
			enabled: teams.gamificationEnabled,
			expiryDays: teams.gamificationPointsExpiryDays,
		})
		.from(teams)
		.where(eq(teams.id, teamId));

	const fresh: CachedTeamConfig = {
		enabled: row?.enabled ?? true,
		expiryDays: row?.expiryDays ?? null,
		cachedAt: now,
	};
	teamConfigCache.set(teamId, fresh);
	return fresh;
}

/** Call after admin updates a team's gamification settings. */
export function invalidateTeamConfigCache(teamId?: string): void {
	if (teamId) teamConfigCache.delete(teamId);
	else teamConfigCache.clear();
}

/**
 * Returns a SQL `created_at >= …` predicate when the team has an expiry
 * window configured, otherwise `undefined` (= no filter).
 *
 * Applied to: XP totals, leaderboards, total_points-badge evaluation, team stats.
 * NOT applied to: streaks, count-based badge evaluation, already-earned badges.
 */
function pointsExpiryWhere(expiryDays: number | null): SQL | undefined {
	if (expiryDays == null || expiryDays <= 0) return undefined;
	return gte(pointEvents.createdAt, sql`now() - make_interval(days => ${expiryDays})`);
}

// ─── Rule cache (TTL 60s, rules rarely change) ──────────────────────────────

interface CachedRules {
	rules: Map<string, typeof pointRules.$inferSelect>;
	expiresAt: number;
}

let ruleCache: CachedRules | null = null;
const RULE_CACHE_TTL_MS = 60_000;

async function getCachedRule(
	db: Db,
	action: string
): Promise<typeof pointRules.$inferSelect | undefined> {
	const now = Date.now();
	if (!ruleCache || now > ruleCache.expiresAt) {
		const allRules = await db.select().from(pointRules);
		const map = new Map<string, typeof pointRules.$inferSelect>();
		for (const r of allRules) map.set(r.action, r);
		ruleCache = { rules: map, expiresAt: now + RULE_CACHE_TTL_MS };
	}
	return ruleCache.rules.get(action);
}

/** Call after admin edits point rules to force fresh data on next award. */
export function invalidateRuleCache(): void {
	ruleCache = null;
}

// ─── Seeding ──────────────────────────────────────────────────────────────────

/**
 * Upserts default badges + point rules into the DB. Safe to call on every startup.
 */
export async function seedBadges(db: Db): Promise<void> {
	await db.transaction(async (tx) => {
		for (const def of DEFAULT_BADGES) {
			await tx
				.insert(badges)
				.values(def)
				.onConflictDoUpdate({
					target: badges.id,
					set: {
						name: def.name,
						description: def.description,
						emoji: def.emoji,
						category: def.category,
						bonusPoints: def.bonusPoints,
						conditionType: def.conditionType,
						conditionEvent: def.conditionEvent,
						conditionThreshold: def.conditionThreshold,
					},
				});
		}

		for (const rule of DEFAULT_POINT_RULES) {
			await tx
				.insert(pointRules)
				.values(rule)
				.onConflictDoUpdate({
					target: pointRules.action,
					set: {
						points: rule.points,
						cooldownMinutes: rule.cooldownMinutes,
						maxPerDay: rule.maxPerDay,
						description: rule.description,
					},
				});
		}
	});
}

// ─── Streak calculation ───────────────────────────────────────────────────────

/**
 * Calculates the current consecutive-day streak for a user.
 * A streak counts today or yesterday as the latest active day.
 * Uses the gap-and-islands approach from the gameability reference.
 */
export async function calculateStreak(db: Db, userId: string, teamId: string): Promise<number> {
	const result = await db.execute(sql`
		WITH daily_activity AS (
			SELECT DISTINCT DATE(${pointEvents.createdAt} AT TIME ZONE 'UTC') AS active_date
			FROM ${pointEvents}
			WHERE ${pointEvents.userId} = ${userId}
				AND ${pointEvents.teamId} = ${teamId}
				AND ${pointEvents.createdAt} > NOW() - INTERVAL '365 days'
		),
		streak_calc AS (
			SELECT
				active_date,
				active_date - (ROW_NUMBER() OVER (ORDER BY active_date))::integer AS grp
			FROM daily_activity
		),
		streaks AS (
			SELECT
				MAX(active_date) AS streak_end,
				COUNT(*) AS streak_length
			FROM streak_calc
			GROUP BY grp
		)
		SELECT streak_length
		FROM streaks
		WHERE streak_end >= CURRENT_DATE - INTERVAL '1 day'
		ORDER BY streak_end DESC
		LIMIT 1
	`);

	return Number(result[0]?.streak_length ?? 0);
}

/**
 * Returns the per-event streak bonus based on current streak length.
 */
function getStreakBonus(streakDays: number): number {
	for (const tier of STREAK_BONUS_TIERS) {
		if (streakDays >= tier.days) return tier.bonusPerEvent;
	}
	return 0;
}

// ─── Award engine ─────────────────────────────────────────────────────────────

export interface AwardResult {
	pointsAwarded: number;
	streakBonus: number;
	streakDays: number;
	blocked: boolean;
	blockReason?: string;
	badgesEarned: Array<{ id: string; name: string; emoji: string; bonusPoints: number }>;
}

const EMPTY_RESULT: AwardResult = {
	pointsAwarded: 0,
	streakBonus: 0,
	streakDays: 0,
	blocked: false,
	badgesEarned: [],
};

/**
 * Core gamification engine. Fully DB-driven.
 *
 * 1. Check team/user opt-out
 * 2. Load point rule from DB → get base points, cooldown, daily limit
 * 3. Enforce cooldown
 * 4. Enforce daily limit
 * 5. Calculate streak bonus
 * 6. Insert point event
 * 7. Evaluate all badge conditions from DB
 */
export async function awardPoints(
	db: Db,
	userId: string,
	teamId: string,
	action: GamificationAction,
	entityId?: string,
	entityType?: string
): Promise<AwardResult> {
	try {
		// 1. Opt-out checks (single JOIN query instead of 2 separate)
		const [ctx] = await db
			.select({
				gamificationEnabled: teams.gamificationEnabled,
				gamificationOptOut: users.gamificationOptOut,
			})
			.from(users)
			.innerJoin(teams, eq(users.teamId, teams.id))
			.where(and(eq(users.id, userId), eq(teams.id, teamId)));
		if (!ctx?.gamificationEnabled || ctx.gamificationOptOut) return EMPTY_RESULT;

		// 2. Load point rule (cached, TTL 60s)
		const rule = await getCachedRule(db, action);

		const basePoints = rule?.points ?? 0;
		if (basePoints === 0) return EMPTY_RESULT;

		// G-2: cooldown/daily-limit checks AND all writes (point event + badge rows +
		// bonus events) run in ONE transaction, serialized per (user, action) by a
		// transaction-scoped advisory lock. Without the lock, two concurrent awards
		// both read "allowed" before either inserts and both bypass the cooldown/limit;
		// without the transaction, a mid-way badge failure would leave a committed
		// point event with no badges. Read-then-write is now atomic + race-safe.
		const outcome = await db.transaction(async (tx) => {
			await tx.execute(
				sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${action}`}, 0))`
			);

			// 3. Cooldown
			if (rule && rule.cooldownMinutes > 0) {
				const [lastEvent] = await tx
					.select({ createdAt: pointEvents.createdAt })
					.from(pointEvents)
					.where(
						and(
							eq(pointEvents.userId, userId),
							eq(pointEvents.teamId, teamId),
							eq(pointEvents.action, action)
						)
					)
					.orderBy(desc(pointEvents.createdAt))
					.limit(1);
				if (
					lastEvent &&
					Date.now() - lastEvent.createdAt.getTime() < rule.cooldownMinutes * 60 * 1000
				) {
					return {
						ok: false as const,
						reason: `Cooldown active (${rule.cooldownMinutes} min)`,
					};
				}
			}

			// 4. Daily limit
			if (rule && rule.maxPerDay > 0) {
				const [todayCount] = await tx
					.select({ total: count() })
					.from(pointEvents)
					.where(
						and(
							eq(pointEvents.userId, userId),
							eq(pointEvents.teamId, teamId),
							eq(pointEvents.action, action),
							gte(pointEvents.createdAt, sql`CURRENT_DATE`)
						)
					);
				if (Number(todayCount?.total ?? 0) >= rule.maxPerDay) {
					return {
						ok: false as const,
						reason: `Daily limit reached (${rule.maxPerDay}/day)`,
					};
				}
			}

			// 5. Streak bonus + pre-insert XP snapshot (for precise level-up detection).
			const streakDaysBefore = await calculateStreak(tx, userId, teamId);
			const streakBonus = getStreakBonus(streakDaysBefore);
			const totalPoints = basePoints + streakBonus;
			const xpBefore = await getUserXP(tx, userId, teamId);

			// 6. Insert point event
			await tx.insert(pointEvents).values({
				userId,
				teamId,
				action,
				points: totalPoints,
				entityId: entityId ?? null,
				entityType: entityType ?? null,
			});

			// 7. Evaluate badges (may insert badge rows + bonus point events)
			const newlyEarned = await evaluateBadges(tx, userId, teamId);

			// 8. Post-insert: recompute streak and RE-READ XP so the level-up check
			//    includes the badge BONUS points just inserted (G-4), not only base+streak.
			const streakDaysAfter = await calculateStreak(tx, userId, teamId);
			const xpAfter = await getUserXP(tx, userId, teamId);

			return {
				ok: true as const,
				totalPoints,
				streakBonus,
				streakDaysBefore,
				streakDaysAfter,
				newlyEarned,
				levelBefore: xpToLevel(xpBefore),
				levelAfter: xpToLevel(xpAfter),
			};
		});

		if (!outcome.ok) {
			return { ...EMPTY_RESULT, blocked: true, blockReason: outcome.reason };
		}

		// 9. Notifications fire AFTER commit (fire-and-forget; notify() logs its own
		//    errors). Uses the outer pool handle — the tx is already finished.
		void dispatchGamificationNotifications(db, {
			userId,
			teamId,
			newlyEarned: outcome.newlyEarned,
			levelBefore: outcome.levelBefore,
			levelAfter: outcome.levelAfter,
			streakDaysBefore: outcome.streakDaysBefore,
			streakDaysAfter: outcome.streakDaysAfter,
		});

		return {
			pointsAwarded: outcome.totalPoints,
			streakBonus: outcome.streakBonus,
			streakDays: outcome.streakDaysAfter,
			blocked: false,
			badgesEarned: outcome.newlyEarned,
		};
	} catch (err) {
		// G-3: a throw here is unexpected (DB/infra) — every domain case returns above.
		// Log AND escalate so a gamification-path outage is visible instead of silently
		// degrading to "0 points"; the award itself stays non-fatal for the user flow.
		logger.error('awardPoints failed', {
			action,
			userId,
			error: err instanceof Error ? err.message : String(err),
		});
		getErrorTracker().captureException(err, {
			level: 'error',
			tags: { subsystem: 'gamification' },
		});
		return EMPTY_RESULT;
	}
}

// ─── Gamification notifications ───────────────────────────────────────────────

/**
 * Fires bell notifications for badge awards, level-ups and streak
 * milestones. Deliberately local here, so that `awardPoints` keeps the flow
 * entirely within one transaction boundary. Swallows its own errors –
 * `notify()` already logs internally.
 */
async function dispatchGamificationNotifications(
	db: Db,
	args: {
		userId: string;
		teamId: string;
		newlyEarned: AwardResult['badgesEarned'];
		levelBefore: number;
		levelAfter: number;
		streakDaysBefore: number;
		streakDaysAfter: number;
	}
): Promise<void> {
	const {
		userId,
		teamId,
		newlyEarned,
		levelBefore,
		levelAfter,
		streakDaysBefore,
		streakDaysAfter,
	} = args;

	// Deep link into the gamification section on /home. Deliberately a hash
	// anchor instead of a query param: on the client the hash is a reliable
	// scroll target, even when the user is already on /home and the path
	// does not change via goto().
	const achievementsUrl = '/home#achievements';

	for (const badge of newlyEarned) {
		// entityId is intentionally omitted: badge IDs are text slugs, but
		// notifications.entity_id is a UUID column — passing a slug would cause
		// `invalid input syntax for type uuid` in PostgreSQL.
		void notify(db, {
			userId,
			teamId,
			template: { type: 'badge_earned', emoji: badge.emoji, badgeName: badge.name },
			entityType: 'badge',
			url: achievementsUrl,
		});
	}

	if (levelAfter > levelBefore) {
		void notify(db, {
			userId,
			teamId,
			template: { type: 'level_up', level: levelAfter },
			entityType: 'level',
			url: achievementsUrl,
		});
	}

	if (streakDaysAfter > streakDaysBefore && isStreakMilestone(streakDaysAfter)) {
		void notify(db, {
			userId,
			teamId,
			template: { type: 'streak_milestone', days: streakDaysAfter },
			entityType: 'streak',
			url: achievementsUrl,
		});
	}
}

// ─── Badge evaluation engine ──────────────────────────────────────────────────

/**
 * Evaluates all badge conditions from DB.
 * Returns list of newly earned badges (this invocation).
 */
async function evaluateBadges(
	db: Db,
	userId: string,
	teamId: string
): Promise<AwardResult['badgesEarned']> {
	// Only load badges the user has NOT yet earned (LEFT JOIN filter)
	const unearnedBadges = await db
		.select({
			id: badges.id,
			name: badges.name,
			description: badges.description,
			emoji: badges.emoji,
			category: badges.category,
			bonusPoints: badges.bonusPoints,
			conditionType: badges.conditionType,
			conditionEvent: badges.conditionEvent,
			conditionThreshold: badges.conditionThreshold,
		})
		.from(badges)
		.leftJoin(userBadges, and(eq(userBadges.badgeId, badges.id), eq(userBadges.userId, userId)))
		.where(isNull(userBadges.id));

	const newlyEarned: AwardResult['badgesEarned'] = [];

	const countBadgesByEvent = new Map<string, typeof unearnedBadges>();
	const otherBadges: typeof unearnedBadges = [];

	for (const badge of unearnedBadges) {
		if (badge.conditionType === 'manual') continue;

		if (badge.conditionType === 'count' && badge.conditionEvent) {
			const list = countBadgesByEvent.get(badge.conditionEvent) ?? [];
			list.push(badge);
			countBadgesByEvent.set(badge.conditionEvent, list);
		} else {
			otherBadges.push(badge);
		}
	}

	for (const [event, eventBadges] of countBadgesByEvent) {
		const [row] = await db
			.select({ total: count() })
			.from(pointEvents)
			.where(
				and(
					eq(pointEvents.userId, userId),
					eq(pointEvents.teamId, teamId),
					eq(pointEvents.action, event)
				)
			);
		const total = Number(row?.total ?? 0);

		for (const badge of eventBadges) {
			if (total >= badge.conditionThreshold) {
				await awardBadge(db, userId, teamId, badge, newlyEarned);
			}
		}
	}

	let totalXp: number | null = null;
	let streak: number | null = null;
	// Expiry applies only to total_points badges, NOT to count badges
	// (otherwise already-completed activities would become invisible).
	const cfg = await getTeamConfig(db, teamId);
	const expiryFilter = pointsExpiryWhere(cfg.expiryDays);

	for (const badge of otherBadges) {
		if (badge.conditionType === 'total_points') {
			if (totalXp === null) {
				const [r] = await db
					.select({ total: sum(pointEvents.points) })
					.from(pointEvents)
					.where(
						and(
							eq(pointEvents.userId, userId),
							eq(pointEvents.teamId, teamId),
							expiryFilter
						)
					);
				totalXp = Number(r?.total ?? 0);
			}
			if (totalXp >= badge.conditionThreshold) {
				await awardBadge(db, userId, teamId, badge, newlyEarned);
			}
		} else if (badge.conditionType === 'streak') {
			if (streak === null) {
				streak = await calculateStreak(db, userId, teamId);
			}
			if (streak >= badge.conditionThreshold) {
				await awardBadge(db, userId, teamId, badge, newlyEarned);
			}
		}
	}

	return newlyEarned;
}

async function awardBadge(
	db: Db,
	userId: string,
	teamId: string,
	badge: { id: string; name: string; emoji: string; bonusPoints: number },
	collector: AwardResult['badgesEarned']
): Promise<void> {
	// G-2: gate the bonus + collector on whether THIS call actually created the
	// userBadges row. The unique (userId, badgeId) constraint means a concurrent or
	// repeated award returns no row here — so the bonus points are inserted exactly
	// once and the badge is reported earned exactly once (no double bonus XP).
	const inserted = await db
		.insert(userBadges)
		.values({ userId, teamId, badgeId: badge.id })
		.onConflictDoNothing()
		.returning({ id: userBadges.id });
	if (inserted.length === 0) return;

	if (badge.bonusPoints > 0) {
		await db.insert(pointEvents).values({
			userId,
			teamId,
			action: `badge_earned_${badge.id}`,
			points: badge.bonusPoints,
			entityId: null,
			entityType: 'badge',
		});
	}

	collector.push({
		id: badge.id,
		name: badge.name,
		emoji: badge.emoji,
		bonusPoints: badge.bonusPoints,
	});
}

/**
 * Resolves the configured points-expiry window for a team. Returns the
 * positive day count if expiry is active, or `null` if points never expire.
 * Cached for 60s alongside the rest of the team config.
 */
export async function getTeamPointsExpiryDays(db: Db, teamId: string): Promise<number | null> {
	const cfg = await getTeamConfig(db, teamId);
	return cfg.expiryDays;
}

// ─── Badge progress ───────────────────────────────────────────────────────────

export interface BadgeProgress {
	badgeId: string;
	name: string;
	description: string;
	emoji: string;
	category: string;
	conditionType: string;
	threshold: number;
	current: number;
	earned: boolean;
}

/**
 * Returns progress for all badges (earned + unearned) for a user.
 */
export async function getBadgeProgress(
	db: Db,
	userId: string,
	teamId: string
): Promise<BadgeProgress[]> {
	const allBadges = await db.select().from(badges).orderBy(badges.category, badges.id);
	const earned = await db
		.select({ badgeId: userBadges.badgeId })
		.from(userBadges)
		.where(eq(userBadges.userId, userId));
	const earnedSet = new Set(earned.map((e) => e.badgeId));

	// Pre-fetch needed stats. total_points badges respect the team's
	// expiry window — count badges intentionally do not.
	const cfg = await getTeamConfig(db, teamId);
	const expiryFilter = pointsExpiryWhere(cfg.expiryDays);

	const [xpRow] = await db
		.select({ total: sum(pointEvents.points) })
		.from(pointEvents)
		.where(and(eq(pointEvents.userId, userId), eq(pointEvents.teamId, teamId), expiryFilter));
	const totalXp = Number(xpRow?.total ?? 0);

	const streak = await calculateStreak(db, userId, teamId);

	// Batch-fetch counts per distinct event
	const events = new Set(
		allBadges
			.filter((b) => b.conditionType === 'count' && b.conditionEvent)
			.map((b) => b.conditionEvent!)
	);
	const eventCounts = new Map<string, number>();
	for (const event of events) {
		const [row] = await db
			.select({ total: count() })
			.from(pointEvents)
			.where(
				and(
					eq(pointEvents.userId, userId),
					eq(pointEvents.teamId, teamId),
					eq(pointEvents.action, event)
				)
			);
		eventCounts.set(event, Number(row?.total ?? 0));
	}

	return allBadges.map((badge) => {
		let current = 0;
		if (badge.conditionType === 'count' && badge.conditionEvent) {
			current = eventCounts.get(badge.conditionEvent) ?? 0;
		} else if (badge.conditionType === 'total_points') {
			current = totalXp;
		} else if (badge.conditionType === 'streak') {
			current = streak;
		}

		return {
			badgeId: badge.id,
			name: badge.name,
			description: badge.description,
			emoji: badge.emoji,
			category: badge.category,
			conditionType: badge.conditionType,
			threshold: badge.conditionThreshold,
			current,
			earned: earnedSet.has(badge.id),
		};
	});
}

// ─── Queries ──────────────────────────────────────────────────────────────────

export async function getUserXP(db: Db, userId: string, teamId: string): Promise<number> {
	const cfg = await getTeamConfig(db, teamId);
	const [row] = await db
		.select({ total: sum(pointEvents.points) })
		.from(pointEvents)
		.where(
			and(
				eq(pointEvents.userId, userId),
				eq(pointEvents.teamId, teamId),
				pointsExpiryWhere(cfg.expiryDays)
			)
		);
	return Number(row?.total ?? 0);
}

export async function getUserBadges(db: Db, userId: string) {
	return db
		.select({
			badgeId: userBadges.badgeId,
			earnedAt: userBadges.earnedAt,
			name: badges.name,
			description: badges.description,
			emoji: badges.emoji,
			category: badges.category,
			bonusPoints: badges.bonusPoints,
		})
		.from(userBadges)
		.innerJoin(badges, eq(userBadges.badgeId, badges.id))
		.where(eq(userBadges.userId, userId))
		.orderBy(userBadges.earnedAt);
}

export async function getLeaderboard(db: Db, teamId: string, limit = 20) {
	const cfg = await getTeamConfig(db, teamId);
	const totalXp = sum(pointEvents.points).as('total_xp');
	return db
		.select({
			userId: pointEvents.userId,
			name: users.name,
			email: users.email,
			totalXp,
		})
		.from(pointEvents)
		.innerJoin(users, eq(pointEvents.userId, users.id))
		.where(
			and(
				eq(pointEvents.teamId, teamId),
				eq(users.gamificationOptOut, false),
				pointsExpiryWhere(cfg.expiryDays)
			)
		)
		.groupBy(pointEvents.userId, users.name, users.email)
		.orderBy(desc(totalXp))
		.limit(limit);
}

export async function getPointHistory(db: Db, userId: string, teamId: string, limit = 20) {
	return db
		.select()
		.from(pointEvents)
		.where(and(eq(pointEvents.userId, userId), eq(pointEvents.teamId, teamId)))
		.orderBy(desc(pointEvents.createdAt))
		.limit(limit);
}

// ─── Point rules queries ──────────────────────────────────────────────────────
//
// F-10-001 / ADR 0006 § 4: `pointRules` is intentionally GLOBAL (no teamId
// column). All point-rule mutations below operate system-wide and are
// gated by the `settings.gamification` capability at the route layer
// (admin form-actions + audit-events). If multi-tenancy ever lands, the
// schema MUST be migrated first — see `db/schema/gamification.ts` JSDoc.

export async function getAllPointRules(db: Db) {
	return db.select().from(pointRules).orderBy(pointRules.action);
}

export async function upsertPointRule(
	db: Db,
	rule: typeof pointRules.$inferInsert
): Promise<typeof pointRules.$inferSelect> {
	const row = firstRowOrThrow(
		await db
			.insert(pointRules)
			.values(rule)
			.onConflictDoUpdate({
				target: pointRules.action,
				set: {
					points: rule.points,
					cooldownMinutes: rule.cooldownMinutes,
					maxPerDay: rule.maxPerDay,
					description: rule.description,
				},
			})
			.returning(),
		'upsertPointRule'
	);
	return row;
}

export async function deletePointRule(db: Db, action: string): Promise<boolean> {
	const result = await db
		.delete(pointRules)
		.where(eq(pointRules.action, action))
		.returning({ action: pointRules.action });
	return result.length > 0;
}

// ─── Admin ────────────────────────────────────────────────────────────────────

export async function setTeamGamification(db: Db, teamId: string, enabled: boolean): Promise<void> {
	await teamRepository.update(db, teamId, { gamificationEnabled: enabled });
	invalidateTeamConfigCache(teamId);
}

export async function getTeamGamificationEnabled(db: Db, teamId: string): Promise<boolean> {
	const [row] = await db
		.select({ gamificationEnabled: teams.gamificationEnabled })
		.from(teams)
		.where(eq(teams.id, teamId));
	return row?.gamificationEnabled ?? true;
}

/**
 * Updates the team's points-expiry window. Pass `null` to disable expiry
 * (points never expire), or a positive integer to expire points after N days.
 *
 * Throws when `expiryDays` is not null and not a positive integer.
 */
export async function setTeamGamificationPointsExpiry(
	db: Db,
	teamId: string,
	expiryDays: number | null
): Promise<void> {
	if (expiryDays !== null) {
		if (!Number.isInteger(expiryDays) || expiryDays <= 0) {
			throw new Error('expiryDays must be a positive integer or null');
		}
	}
	await teamRepository.update(db, teamId, { gamificationPointsExpiryDays: expiryDays });
	invalidateTeamConfigCache(teamId);
}

export async function setUserGamificationOptOut(
	db: Db,
	userId: string,
	optOut: boolean
): Promise<void> {
	await userRepository.update(db, { id: userId }, { gamificationOptOut: optOut });
}

// F-10-001 / ADR 0006 § 4: `badges` is intentionally GLOBAL (no teamId
// column). Badge upserts/deletes below are system-wide and gated by the
// `settings.gamification` capability at the admin route layer. See the
// schema-level JSDoc in `db/schema/gamification.ts` for the multi-tenant
// migration plan if this assumption ever changes.

export async function getAllBadges(db: Db) {
	return db.select().from(badges).orderBy(badges.category, badges.id);
}

export async function upsertBadge(
	db: Db,
	badge: typeof badges.$inferInsert
): Promise<typeof badges.$inferSelect> {
	const row = firstRowOrThrow(
		await db
			.insert(badges)
			.values(badge)
			.onConflictDoUpdate({
				target: badges.id,
				set: {
					name: badge.name,
					description: badge.description,
					emoji: badge.emoji,
					category: badge.category,
					bonusPoints: badge.bonusPoints,
					conditionType: badge.conditionType,
					conditionEvent: badge.conditionEvent,
					conditionThreshold: badge.conditionThreshold,
				},
			})
			.returning(),
		'upsertBadge'
	);
	return row;
}

export async function deleteBadge(db: Db, badgeId: string): Promise<boolean> {
	const result = await db
		.delete(badges)
		.where(eq(badges.id, badgeId))
		.returning({ id: badges.id });
	return result.length > 0;
}

export async function resetUserPoints(db: Db, userId: string, teamId: string): Promise<void> {
	await db
		.delete(pointEvents)
		.where(and(eq(pointEvents.userId, userId), eq(pointEvents.teamId, teamId)));
	await db
		.delete(userBadges)
		.where(and(eq(userBadges.userId, userId), eq(userBadges.teamId, teamId)));
}

export async function adminAwardPoints(
	db: Db,
	userId: string,
	teamId: string,
	points: number,
	reason: string
): Promise<void> {
	await db.insert(pointEvents).values({
		userId,
		teamId,
		action: `admin_award:${reason.slice(0, 64)}`,
		points,
		entityId: null,
		entityType: 'admin',
	});
}

export async function getGamificationStats(db: Db, teamId: string) {
	const cfg = await getTeamConfig(db, teamId);

	const [totalPointsRow] = await db
		.select({ total: sum(pointEvents.points) })
		.from(pointEvents)
		.where(and(eq(pointEvents.teamId, teamId), pointsExpiryWhere(cfg.expiryDays)));

	const [badgesEarnedRow] = await db
		.select({ total: count() })
		.from(userBadges)
		.where(eq(userBadges.teamId, teamId));

	const [activeUsersRow] = await db
		.select({ total: sql<number>`count(distinct ${pointEvents.userId})` })
		.from(pointEvents)
		.where(eq(pointEvents.teamId, teamId));

	const [optedOutRow] = await db
		.select({ total: count() })
		.from(users)
		.where(and(eq(users.teamId, teamId), eq(users.gamificationOptOut, true)));

	return {
		totalPoints: Number(totalPointsRow?.total ?? 0),
		badgesEarned: Number(badgesEarnedRow?.total ?? 0),
		activeUsers: Number(activeUsersRow?.total ?? 0),
		optedOutUsers: Number(optedOutRow?.total ?? 0),
	};
}
