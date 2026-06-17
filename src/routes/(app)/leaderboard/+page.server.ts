import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { requirePageUser } from '$lib/server/api-helpers';
import {
	getLeaderboard,
	getUserBadges,
	getUserXP,
	getTeamGamificationEnabled,
	getBadgeProgress,
	calculateStreak,
} from '$lib/server/gamification/service';

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requirePageUser(locals, url);
	const teamId = user.teamId;
	const userId = user.id;

	const teamGamificationEnabled = await getTeamGamificationEnabled(locals.db, teamId);
	const userOptedOut = user.gamificationOptOut ?? false;

	if (!teamGamificationEnabled || userOptedOut) {
		redirect(303, '/home');
	}

	const [board, myBadges, myXp, badgeProgress, streak] = await Promise.all([
		getLeaderboard(locals.db, teamId, 20),
		getUserBadges(locals.db, userId),
		getUserXP(locals.db, userId, teamId),
		getBadgeProgress(locals.db, userId, teamId),
		calculateStreak(locals.db, userId, teamId),
	]);

	return { board, myBadges, myXp, badgeProgress, streak };
};
