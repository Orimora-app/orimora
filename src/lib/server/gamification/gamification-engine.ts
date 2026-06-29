/**
 * Gamification award engine (service.ts decomposition, PR-5).
 *
 * The write path: awardPoints (advisory-locked transaction), streak + XP reads
 * it owns (calculateStreak, getUserXP), badge evaluation, and the post-commit
 * notification dispatch. Depends only on gamification-config (acyclic).
 */
import { eq, and, desc, count, sum, sql, gte, isNull } from 'drizzle-orm';
import { pointEvents, userBadges, badges, users, teams } from '$lib/server/db/schema';
import { STREAK_BONUS_TIERS } from './badges';
import type { GamificationAction } from './actions';
import { xpToLevel, isStreakMilestone } from '$lib/shared/gamification-levels';
import { notify } from '$lib/server/services/notify';
import { logger } from '$lib/server/logger';
import { getErrorTracker } from '$lib/server/observability/error-tracker';
import { type DbOrTx as Db } from '$lib/server/db';
import { getCachedRule, getTeamConfig, pointsExpiryWhere } from './gamification-config';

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
