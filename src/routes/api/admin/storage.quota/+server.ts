import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, ok, fail, capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	setTeamQuota,
	setUserSoftLimit,
	resetUserNotice,
} from '#lib/server/services/storage-quota.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';
import { z } from 'zod';

const GiByte = 1024 * 1024 * 1024;
const MAX_QUOTA_GIB = 10 * 1024; // 10 TiB safety ceiling

const TeamQuotaSchema = z.object({
	/** Null clears the custom quota and restores the env default. */
	quotaBytes: z
		.number()
		.int()
		.min(0)
		.max(MAX_QUOTA_GIB * 1024)
		.nullable(),
});

const UserSoftLimitSchema = z.object({
	userId: z.string().uuid(),
	/** Null removes the soft limit for this user. */
	softLimitBytes: z
		.number()
		.int()
		.min(0)
		.max(MAX_QUOTA_GIB * 1024)
		.nullable(),
});

const ResetNoticeSchema = z.object({
	userId: z.string().uuid(),
});

void GiByte; // imported for documentation purposes

/**
 * PATCH /api/admin/storage.quota
 *
 * Body: { action: 'setTeamQuota' | 'setUserSoftLimit' | 'resetNotice', ...fields }
 * System-admin only.
 */
export const PATCH: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const cu = capabilityUserFromLocals(event.locals);
	if (!can(cu, 'settings.team_edit')) return fail('Admin access required', 403);
	if (!user.teamId) return fail('No team', 400);

	const db = event.locals.db;
	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		return fail('Invalid JSON body', 400);
	}

	const raw = body as Record<string, unknown>;
	const action = raw.action as string;

	if (action === 'setTeamQuota') {
		const parsed = TeamQuotaSchema.safeParse({ quotaBytes: raw.quotaBytes });
		if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Invalid quota', 400);

		await setTeamQuota(db, {
			teamId: user.teamId,
			newQuotaBytes: parsed.data.quotaBytes,
		});
		await logAuditEvent(db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'storage.team_quota_update',
			resourceType: 'team',
			resourceId: user.teamId,
			metadata: { quotaBytes: parsed.data.quotaBytes },
		}).catch(() => {});
		return ok({ updated: true });
	}

	if (action === 'setUserSoftLimit') {
		const parsed = UserSoftLimitSchema.safeParse({
			userId: raw.userId,
			softLimitBytes: raw.softLimitBytes,
		});
		if (!parsed.success)
			return fail(parsed.error.issues[0]?.message ?? 'Invalid soft limit', 400);

		await setUserSoftLimit(db, {
			userId: parsed.data.userId,
			teamId: user.teamId,
			newSoftLimitBytes: parsed.data.softLimitBytes,
		});
		await logAuditEvent(db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'storage.user_soft_limit_update',
			resourceType: 'user',
			resourceId: parsed.data.userId,
			metadata: { softLimitBytes: parsed.data.softLimitBytes },
		}).catch(() => {});
		return ok({ updated: true });
	}

	if (action === 'resetNotice') {
		const parsed = ResetNoticeSchema.safeParse({ userId: raw.userId });
		if (!parsed.success) return fail('Invalid user ID', 400);

		await resetUserNotice(db, parsed.data.userId, user.teamId);
		await logAuditEvent(db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'storage.notice_reset',
			resourceType: 'user',
			resourceId: parsed.data.userId,
		}).catch(() => {});
		return ok({ updated: true });
	}

	return fail(`Unknown action: ${action}`, 400);
};
