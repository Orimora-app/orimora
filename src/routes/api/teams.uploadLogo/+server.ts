import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, ok, fail, capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { setTeamLogo, removeTeamLogo } from '#lib/server/services/team-logos.ts';
import { ImageUploadError } from '#lib/server/services/image-upload.ts';
import { QuotaExceededError } from '#lib/server/services/storage-quota.ts';

export const config = { bodySizeLimit: 4 * 1024 * 1024 };

// F-03-011 — team logo changes are rare admin actions; tight team-scoped bucket.
const UPLOAD_RATE_LIMIT_MAX = 5;
const UPLOAD_RATE_LIMIT_WINDOW_SEC = 60;

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const cu = capabilityUserFromLocals(event.locals);
	if (!can(cu, 'settings.team_edit')) return fail('Insufficient permissions', 403);
	if (!user.teamId) return fail('No team', 400);

	// Team-scoped (not user-scoped): the interesting threat is multiple
	// compromised admins on the same team racing to fill disk via logo churn.
	const limit = await checkRateLimit(`upload:logo:${user.teamId}`, {
		max: UPLOAD_RATE_LIMIT_MAX,
		window: UPLOAD_RATE_LIMIT_WINDOW_SEC,
	});
	if (!limit.allowed) {
		return fail(
			`Logo upload rate limit exceeded. Max ${UPLOAD_RATE_LIMIT_MAX} per minute per team.`,
			429
		);
	}

	const db = event.locals.db;
	const contentType = event.request.headers.get('content-type') ?? '';
	if (!contentType.includes('multipart/form-data')) {
		return fail('Expected multipart/form-data', 400);
	}

	let formData: FormData;
	try {
		formData = await event.request.formData();
	} catch {
		return fail('Failed to parse form data – file may exceed size limit', 400);
	}

	const file = formData.get('file');
	if (!(file instanceof File)) return fail('Missing file field', 400);

	const bytes = Buffer.from(await file.arrayBuffer());
	try {
		const result = await setTeamLogo({
			db,
			teamId: user.teamId,
			userId: user.id,
			bytes,
			declaredMime: file.type,
			originalName: file.name,
		});
		return ok({ logoUrl: result.logoUrl });
	} catch (err) {
		if (err instanceof ImageUploadError) return fail(err.message, err.httpStatus);
		if (err instanceof QuotaExceededError) {
			return fail(err.status.hint, 413, {
				code: 'storage_quota_exceeded',
				scope: err.scope,
				usedBytes: err.status.usedBytes,
				quotaBytes: err.status.quotaBytes,
				incomingBytes: err.status.incomingBytes,
			});
		}
		throw err;
	}
};

export const DELETE: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const cu = capabilityUserFromLocals(event.locals);
	if (!can(cu, 'settings.team_edit')) return fail('Insufficient permissions', 403);
	if (!user.teamId) return fail('No team', 400);

	await removeTeamLogo(event.locals.db, user.teamId);
	return ok({ logoUrl: null });
};
