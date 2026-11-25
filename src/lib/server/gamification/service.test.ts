import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { awardPoints } from './gamification-engine';
import { seedBadges } from './gamification-config';
import { GAMIFICATION_ACTIONS } from './actions';
import { pointEvents, userBadges, users } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

// PR-3: awardPoints now runs its cooldown/limit checks + writes in one
// advisory-locked transaction, the badge bonus is idempotent, and level-up XP
// is re-read after badge evaluation. These integration tests cover the engine's
// observable contract (the concurrency guarantee itself is single-writer here).
describe('awardPoints engine (PR-3)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('gami-award-' + Date.now(), db);
		teamId = seed.team.id;
		userId = seed.user.id;
		await seedBadges(db); // seeds DEFAULT_POINT_RULES + DEFAULT_BADGES
	});

	it('awards base points and earns a threshold-1 badge exactly once (no double bonus)', async () => {
		const db = getDb();
		const first = await awardPoints(db, userId, teamId, GAMIFICATION_ACTIONS.DOCUMENT_CREATED);
		expect(first.blocked).toBe(false);
		expect(first.pointsAwarded).toBeGreaterThan(0);
		expect(first.badgesEarned.some((b) => b.id === 'first_doc')).toBe(true);

		// Second create: first_doc already earned → not reported again, bonus not re-inserted.
		const second = await awardPoints(db, userId, teamId, GAMIFICATION_ACTIONS.DOCUMENT_CREATED);
		expect(second.badgesEarned.some((b) => b.id === 'first_doc')).toBe(false);

		const bonus = await db
			.select({ id: pointEvents.id })
			.from(pointEvents)
			.where(
				and(
					eq(pointEvents.userId, userId),
					eq(pointEvents.action, 'badge_earned_first_doc')
				)
			);
		expect(bonus.length).toBe(1); // bonus awarded exactly once

		const earned = await db
			.select({ id: userBadges.id })
			.from(userBadges)
			.where(and(eq(userBadges.userId, userId), eq(userBadges.badgeId, 'first_doc')));
		expect(earned.length).toBe(1);
	});

	it('blocks a second award inside the cooldown window', async () => {
		const db = getDb();
		// document_updated has a 60-minute cooldown.
		const a = await awardPoints(db, userId, teamId, GAMIFICATION_ACTIONS.DOCUMENT_UPDATED);
		expect(a.blocked).toBe(false);

		const b = await awardPoints(db, userId, teamId, GAMIFICATION_ACTIONS.DOCUMENT_UPDATED);
		expect(b.blocked).toBe(true);
		expect(b.blockReason).toMatch(/Cooldown/);
	});

	it('returns EMPTY_RESULT when the user opted out (no point event written)', async () => {
		const db = getDb();
		const optOut = await seedTestTeam('gami-optout-' + Date.now(), db);
		await db
			.update(users)
			.set({ gamificationOptOut: true })
			.where(eq(users.id, optOut.user.id));

		const r = await awardPoints(
			db,
			optOut.user.id,
			optOut.team.id,
			GAMIFICATION_ACTIONS.DOCUMENT_CREATED
		);
		expect(r.pointsAwarded).toBe(0);
		const events = await db
			.select({ id: pointEvents.id })
			.from(pointEvents)
			.where(eq(pointEvents.userId, optOut.user.id));
		expect(events.length).toBe(0);
	});
});
