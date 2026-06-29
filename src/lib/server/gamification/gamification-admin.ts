/**
 * Gamification admin CRUD (service.ts decomposition, PR-5).
 *
 * Settings + rules/badges management + manual point adjustments. Writes to
 * guarded tables go through their repositories; cache writes invalidate the
 * config caches. Depends on gamification-config for invalidation.
 */
import { eq, and } from 'drizzle-orm';
import { pointEvents, userBadges, badges, pointRules, teams } from '$lib/server/db/schema';
import { firstRowOrThrow, type DbOrTx as Db } from '$lib/server/db';
import { userRepository } from '$lib/server/repositories/userRepository';
import { teamRepository } from '$lib/server/repositories/teamRepository';
import { invalidateTeamConfigCache } from './gamification-config';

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
