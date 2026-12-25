/**
 * Gamification read queries (service.ts decomposition, PR-5).
 *
 * Pure reads for the UI/API: badge progress, leaderboard, point history, team
 * stats, user badges. Depends only on gamification-config (flags/expiry/streak) —
 * no coupling to the write-path engine.
 */
import { eq, and, desc, count, sum, sql } from 'drizzle-orm';
import { pointEvents, userBadges, badges, users } from '#lib/server/db/schema/index.ts';
import { type DbOrTx as Db } from '#lib/server/db/index.ts';
import { getTeamConfig, pointsExpiryWhere, calculateStreak } from './gamification-config';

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
 * Returns progress for all badges (earned + unearned) for a user. A hidden
 * badge appears only once it is earned: showing its progress would turn the
 * surprise into a target.
 */
export async function getBadgeProgress(
	db: Db,
	userId: string,
	teamId: string
): Promise<BadgeProgress[]> {
	const everyBadge = await db.select().from(badges).orderBy(badges.category, badges.id);
	const earned = await db
		.select({ badgeId: userBadges.badgeId })
		.from(userBadges)
		.where(eq(userBadges.userId, userId));
	const earnedSet = new Set(earned.map((e) => e.badgeId));
	const allBadges = everyBadge.filter((badge) => !badge.hidden || earnedSet.has(badge.id));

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
	// M-1: deliberately NOT selecting users.email — the leaderboard ships to every
	// teammate, and a raw e-mail per row is PII the UI does not need (data
	// minimisation). Nameless users get a neutral fallback label client-side.
	return db
		.select({
			userId: pointEvents.userId,
			name: users.name,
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
