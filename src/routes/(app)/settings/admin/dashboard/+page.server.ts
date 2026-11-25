import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { getTeamDashboardStats } from '#lib/server/services/dashboard.ts';

export const load: PageServerLoad = async ({ locals }) => {
	const user = locals.user;
	const cu = capabilityUserFromLocals(locals);
	if (!user?.teamId || !can(cu, 'settings.team_edit')) {
		error(403, 'Admin access required');
	}

	// A3-M-38: stats query lives in the service layer, not inline in the loader.
	const stats = await getTeamDashboardStats(locals.db, user.teamId);

	const uptimeSeconds = Math.floor(process.uptime());
	const uptimeHours = Math.floor(uptimeSeconds / 3600);
	const uptimeMinutes = Math.floor((uptimeSeconds % 3600) / 60);

	return {
		stats,
		system: {
			// F-10-003: exact Node.js version is information-disclosure for targeted
			// CVE attacks. We expose only the major (e.g. "22") which is sufficient
			// for operator awareness and does not pin a specific patchlevel.
			nodeMajor: process.version.split('.')[0]?.replace('v', '') ?? 'unknown',
			platform: process.platform,
			uptimeLabel: `${uptimeHours}h ${uptimeMinutes}m`,
			memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
		},
	};
};
