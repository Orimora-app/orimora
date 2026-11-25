import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { getLeaderboard } from '#lib/server/gamification/gamification-queries.ts';

const LEADERBOARD_PAGE_SIZE = 20;

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);

	const board = await getLeaderboard(event.locals.db, user.teamId, LEADERBOARD_PAGE_SIZE);
	return ok(board);
};
