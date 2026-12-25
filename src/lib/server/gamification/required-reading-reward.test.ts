import { describe, it, expect, beforeEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { awardPoints } from './gamification-engine';
import { invalidateRuleCache, seedBadges } from './gamification-config';
import { getBadgeProgress, getUserBadges } from './gamification-queries';
import { GAMIFICATION_ACTIONS, isCountOnlyAction } from './actions';
import { STREAK_BONUS_TIERS } from './badges';
import { badges, pointEvents, pointRules, userBadges } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

const COMPLETED = GAMIFICATION_ACTIONS.REQUIRED_DOCUMENT_COMPLETED;
const BADGE_ID = 'required_reading_10';
const BADGE_THRESHOLD = 10;
const DAY_MS = 86_400_000;

// Decision E7 of audit/2026-12-24-pflegezyklus-kaizen-design.md.
describe('reward for required reading (E7)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeEach(async () => {
		const db = getDb();
		const seed = await seedTestTeam('reqread-reward-' + crypto.randomUUID(), db);
		teamId = seed.team.id;
		userId = seed.user.id;
		await seedBadges(db);
		invalidateRuleCache();
	});

	const complete = () => awardPoints(getDb(), userId, teamId, COMPLETED, crypto.randomUUID());
	const completionEvents = () =>
		getDb()
			.select({ points: pointEvents.points })
			.from(pointEvents)
			.where(and(eq(pointEvents.userId, userId), eq(pointEvents.action, COMPLETED)));
	const holdsBadge = async (badgeId: string) =>
		(await getUserBadges(getDb(), userId)).some((badge) => badge.badgeId === badgeId);

	it('should record a completion without points', async () => {
		const award = await complete();

		expect(award.blocked).toBe(false);
		expect(award.pointsAwarded).toBe(0);
		expect(await completionEvents()).toEqual([{ points: 0 }]);
	});

	it('should ignore a point rule that an older installation still has', async () => {
		await getDb()
			.insert(pointRules)
			.values({ action: COMPLETED, points: 15, cooldownMinutes: 0, maxPerDay: 1 });
		invalidateRuleCache();

		await complete();
		const second = await complete();

		expect(second.blocked).toBe(false);
		expect(await completionEvents()).toEqual([{ points: 0 }, { points: 0 }]);
	});

	it('should add no streak bonus to a completion', async () => {
		const db = getDb();
		const streakDays = Math.min(...STREAK_BONUS_TIERS.map((tier) => tier.days));
		for (let day = 1; day <= streakDays; day++) {
			await db.insert(pointEvents).values({
				userId,
				teamId,
				action: GAMIFICATION_ACTIONS.DOCUMENT_CREATED,
				points: 1,
				createdAt: new Date(Date.now() - day * DAY_MS),
			});
		}

		const award = await complete();

		expect(award.streakDays).toBeGreaterThanOrEqual(streakDays);
		expect(award.pointsAwarded).toBe(0);
		expect(award.streakBonus).toBe(0);
	});

	it('should award the badge at the tenth completion, without bonus points', async () => {
		for (let i = 1; i < BADGE_THRESHOLD; i++) await complete();
		const before = await holdsBadge(BADGE_ID);

		const tenth = await complete();

		expect(before).toBe(false);
		expect(tenth.badgesEarned).toEqual([
			expect.objectContaining({ id: BADGE_ID, bonusPoints: 0 }),
		]);
		expect(tenth.pointsAwarded).toBe(0);
		const bonusEvents = await getDb()
			.select({ id: pointEvents.id })
			.from(pointEvents)
			.where(
				and(
					eq(pointEvents.userId, userId),
					eq(pointEvents.action, `badge_earned_${BADGE_ID}`)
				)
			);
		expect(bonusEvents).toHaveLength(0);
	});

	it('should keep the badge out of the overview until it is earned', async () => {
		for (let i = 1; i < BADGE_THRESHOLD; i++) await complete();
		const before = await getBadgeProgress(getDb(), userId, teamId);

		await complete();
		const after = await getBadgeProgress(getDb(), userId, teamId);

		expect(before.some((badge) => badge.badgeId === BADGE_ID)).toBe(false);
		expect(after.find((badge) => badge.badgeId === BADGE_ID)).toMatchObject({ earned: true });
	});

	it('should not award the two retired badges any more, and leave them to their holders', async () => {
		const db = getDb();
		// The state migration 0112 leaves on an installation that had them.
		const retired = { conditionType: 'manual', hidden: true, conditionEvent: COMPLETED };
		await db
			.insert(badges)
			.values([
				{
					id: 'compliant_reader',
					name: 'Compliant Reader',
					description: 'd',
					emoji: '📖',
					conditionThreshold: 5,
					...retired,
				},
				{
					id: 'fully_compliant',
					name: 'Fully Compliant',
					description: 'd',
					emoji: '🎓',
					conditionThreshold: 25,
					...retired,
				},
			])
			.onConflictDoUpdate({ target: badges.id, set: retired });
		await db.insert(userBadges).values({ userId, teamId, badgeId: 'compliant_reader' });

		for (let i = 0; i < 25; i++) await complete();
		const progress = await getBadgeProgress(db, userId, teamId);

		expect(await holdsBadge('compliant_reader')).toBe(true);
		expect(await holdsBadge('fully_compliant')).toBe(false);
		expect(progress.some((badge) => badge.badgeId === 'compliant_reader')).toBe(true);
		expect(progress.some((badge) => badge.badgeId === 'fully_compliant')).toBe(false);
	});

	it('should know which actions are count-only', () => {
		expect(isCountOnlyAction(COMPLETED)).toBe(true);
		expect(isCountOnlyAction(GAMIFICATION_ACTIONS.DOCUMENT_CREATED)).toBe(false);
		expect(isCountOnlyAction('no_such_action')).toBe(false);
	});
});
