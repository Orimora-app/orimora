import { redirect, error } from '@sveltejs/kit';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { getTeamStorageStatus, formatBytes } from '#lib/server/services/storage-quota.ts';
import { config } from '#lib/server/config.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	const cu = capabilityUserFromLocals(locals);
	if (!can(cu, 'settings.team_edit')) error(403, 'Admin access required');

	const teamId = locals.user.teamId;
	const teamStatus = await getTeamStorageStatus(locals.db, teamId);

	return {
		teamStatus: {
			usedBytes: teamStatus.usedBytes,
			usedFormatted: formatBytes(teamStatus.usedBytes),
			quotaBytes: teamStatus.quotaBytes,
			quotaFormatted: formatBytes(teamStatus.quotaBytes),
			isCustomQuota: teamStatus.isCustomQuota,
			percent: teamStatus.percent,
			state: teamStatus.state,
			byKind: {
				attachment: teamStatus.byKind.attachment,
				attachmentFormatted: formatBytes(teamStatus.byKind.attachment),
				avatar: teamStatus.byKind.avatar,
				avatarFormatted: formatBytes(teamStatus.byKind.avatar),
				teamLogo: teamStatus.byKind.team_logo,
				teamLogoFormatted: formatBytes(teamStatus.byKind.team_logo),
			},
		},
		defaultQuotaBytes: config.storage.defaultTeamQuotaBytes,
		defaultQuotaFormatted: formatBytes(config.storage.defaultTeamQuotaBytes),
		warnPercent: config.storage.warnPercent,
	};
};
