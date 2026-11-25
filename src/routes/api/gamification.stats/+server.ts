import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { getUserXP } from '#lib/server/gamification/gamification-engine.ts';
import { getUserBadges, getPointHistory } from '#lib/server/gamification/gamification-queries.ts';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);

	const [xp, earnedBadges, history] = await Promise.all([
		getUserXP(event.locals.db, user.id, user.teamId),
		getUserBadges(event.locals.db, user.id),
		getPointHistory(event.locals.db, user.id, user.teamId, 10),
	]);

	return ok({ xp, badges: earnedBadges, history });
};
