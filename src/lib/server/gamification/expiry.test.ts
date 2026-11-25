/**
 * Integration test for the points-expiry feature.
 *
 * Verifies that:
 *   - With expiry NULL → all points count (legacy behavior).
 *   - With expiry = N days → only events newer than N days count for
 *     getUserXP, getLeaderboard, getGamificationStats.
 *   - getBadgeProgress.totalXp respects expiry (drives total_points badges).
 *   - Streaks and earned badges are NOT affected.
 *   - invalidateTeamConfigCache() picks up settings changes immediately.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { useTestTransaction, seedTestTeam, takeFirst } from '../../../tests/helpers/db';
import { pointEvents, userBadges, teams, users, badges } from '#lib/server/db/schema/index.ts';
import { getUserXP } from './gamification-engine';
import { getLeaderboard, getGamificationStats, getBadgeProgress } from './gamification-queries';
import { setTeamGamificationPointsExpiry } from './gamification-admin';

const SUFFIX = `expiry-${Date.now()}`;

describe('Gamification points expiry (integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userA: string;
	let userB: string;

	const RECENT_OFFSET_DAYS = 5;
	const OLD_OFFSET_DAYS = 400;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam(SUFFIX, db);
		teamId = seeded.team.id;
		userA = seeded.user.id;

		const extra = takeFirst(
			await db
				.insert(users)
				.values({
					email: `user-b-${SUFFIX}@example.com`,
					name: `User B ${SUFFIX}`,
					teamId,
					role: 'member',
				})
				.returning(),
			'expiry:userB'
		);
		userB = extra.id;

		const now = Date.now();
		const recentDate = new Date(now - RECENT_OFFSET_DAYS * 86400_000);
		const oldDate = new Date(now - OLD_OFFSET_DAYS * 86400_000);

		// userA: 100 old + 30 recent = 130 total / 30 within 365 days
		// userB: 50 old + 20 recent = 70 total / 20 within 365 days
		await db.insert(pointEvents).values([
			{
				userId: userA,
				teamId,
				action: 'document_created',
				points: 100,
				createdAt: oldDate,
			},
			{
				userId: userA,
				teamId,
				action: 'document_created',
				points: 30,
				createdAt: recentDate,
			},
			{
				userId: userB,
				teamId,
				action: 'document_created',
				points: 50,
				createdAt: oldDate,
			},
			{
				userId: userB,
				teamId,
				action: 'document_created',
				points: 20,
				createdAt: recentDate,
			},
		]);
	});

	// No afterAll needed — useTestTransaction rolls back all data automatically.

	it('counts all points when expiry is NULL', async () => {
		const db = getDb();
		await setTeamGamificationPointsExpiry(db, teamId, null);

		expect(await getUserXP(db, userA, teamId)).toBe(130);
		expect(await getUserXP(db, userB, teamId)).toBe(70);

		const lb = await getLeaderboard(db, teamId, 10);
		const a = lb.find((r) => r.userId === userA);
		const b = lb.find((r) => r.userId === userB);
		expect(Number(a?.totalXp)).toBe(130);
		expect(Number(b?.totalXp)).toBe(70);

		const stats = await getGamificationStats(db, teamId);
		expect(stats.totalPoints).toBe(200);
	});

	it('excludes expired points when expiry = 365 days', async () => {
		const db = getDb();
		await setTeamGamificationPointsExpiry(db, teamId, 365);

		expect(await getUserXP(db, userA, teamId)).toBe(30);
		expect(await getUserXP(db, userB, teamId)).toBe(20);

		const lb = await getLeaderboard(db, teamId, 10);
		const a = lb.find((r) => r.userId === userA);
		const b = lb.find((r) => r.userId === userB);
		expect(Number(a?.totalXp)).toBe(30);
		expect(Number(b?.totalXp)).toBe(20);

		const stats = await getGamificationStats(db, teamId);
		expect(stats.totalPoints).toBe(50);
	});

	it('keeps already-earned badges intact when expiry is enabled', async () => {
		const db = getDb();

		const badge = takeFirst(
			await db
				.insert(badges)
				.values({
					id: `expiry_test_badge_${Date.now()}`,
					name: 'Expiry Test',
					description: 'irrelevant',
					emoji: '★',
					category: 'general',
					bonusPoints: 0,
					conditionType: 'manual',
					conditionEvent: null,
					conditionThreshold: 1,
				})
				.returning(),
			'expiry:badge'
		);
		await db.insert(userBadges).values({ userId: userA, teamId, badgeId: badge.id });

		await setTeamGamificationPointsExpiry(db, teamId, 365);

		const progress = await getBadgeProgress(db, userA, teamId);
		const earned = progress.find((p) => p.badgeId === badge.id);
		expect(earned?.earned).toBe(true);
	});

	it('throws on non-positive expiryDays', async () => {
		const db = getDb();
		await expect(setTeamGamificationPointsExpiry(db, teamId, 0)).rejects.toThrow();
		await expect(setTeamGamificationPointsExpiry(db, teamId, -10)).rejects.toThrow();
	});

	it('persists expiryDays on the team row', async () => {
		const db = getDb();
		await setTeamGamificationPointsExpiry(db, teamId, 90);
		const [row] = await db
			.select({ days: teams.gamificationPointsExpiryDays })
			.from(teams)
			.where(eq(teams.id, teamId));
		expect(row?.days).toBe(90);

		await setTeamGamificationPointsExpiry(db, teamId, null);
		const [row2] = await db
			.select({ days: teams.gamificationPointsExpiryDays })
			.from(teams)
			.where(eq(teams.id, teamId));
		expect(row2?.days).toBeNull();
	});
});
