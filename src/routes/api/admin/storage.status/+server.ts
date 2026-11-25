import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, ok, fail, capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	getTeamStorageStatus,
	getUserStorageStatus,
	formatBytes,
} from '#lib/server/services/storage-quota.ts';
import { users } from '#lib/server/db/schema/index.ts';
import { eq, asc } from 'drizzle-orm';
import { config } from '#lib/server/config.ts';

/**
 * GET /api/admin/storage.status
 *
 * Returns team-level quota status + per-member storage snapshot.
 * System-admin only.
 */
export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const cu = capabilityUserFromLocals(event.locals);
	if (!can(cu, 'settings.team_edit')) return fail('Admin access required', 403);
	if (!user.teamId) return fail('No team', 400);

	const db = event.locals.db;

	const [teamStatus, memberRows] = await Promise.all([
		getTeamStorageStatus(db, user.teamId),
		db
			.select({
				id: users.id,
				name: users.name,
				email: users.email,
				storageSoftLimitBytes: users.storageSoftLimitBytes,
				storageNoticeAcknowledgedAt: users.storageNoticeAcknowledgedAt,
				avatarUrl: users.avatarUrl,
			})
			.from(users)
			.where(eq(users.teamId, user.teamId))
			.orderBy(asc(users.name)),
	]);

	const memberStatuses = await Promise.all(
		memberRows.map(async (m) => {
			const status = await getUserStorageStatus(db, m.id);
			return {
				id: m.id,
				name: m.name,
				email: m.email,
				avatarUrl: m.avatarUrl,
				usedBytes: status.usedBytes,
				usedFormatted: formatBytes(status.usedBytes),
				softLimitBytes: m.storageSoftLimitBytes,
				softLimitFormatted: m.storageSoftLimitBytes
					? formatBytes(m.storageSoftLimitBytes)
					: null,
				percent: status.percent,
				state: status.state,
				noticeActive: status.noticeAcknowledged,
			};
		})
	);

	return ok({
		team: {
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
			defaultQuotaBytes: config.storage.defaultTeamQuotaBytes,
			defaultQuotaFormatted: formatBytes(config.storage.defaultTeamQuotaBytes),
		},
		members: memberStatuses,
	});
};
