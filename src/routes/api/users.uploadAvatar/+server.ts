import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, ok, fail } from '#lib/server/api-helpers.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { setUserAvatar, removeUserAvatar } from '#lib/server/services/avatars.ts';
import { ImageUploadError } from '#lib/server/services/image-upload.ts';
import { QuotaExceededError } from '#lib/server/services/storage-quota.ts';

export const config = { bodySizeLimit: 4 * 1024 * 1024 };

// F-03-011 — avatars are tiny (≤ 2 MB) and changed rarely; tight bucket.
const UPLOAD_RATE_LIMIT_MAX = 10;
const UPLOAD_RATE_LIMIT_WINDOW_SEC = 60;

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const db = event.locals.db;

	const limit = await checkRateLimit(`upload:avatar:${user.id}`, {
		max: UPLOAD_RATE_LIMIT_MAX,
		window: UPLOAD_RATE_LIMIT_WINDOW_SEC,
	});
	if (!limit.allowed) {
		return fail(
			`Avatar upload rate limit exceeded. Max ${UPLOAD_RATE_LIMIT_MAX} uploads per minute.`,
			429
		);
	}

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
		const result = await setUserAvatar({
			db,
			userId: user.id,
			teamId: user.teamId,
			bytes,
			declaredMime: file.type,
			originalName: file.name,
		});
		return ok(
			{ avatarUrl: result.avatarUrl },
			200,
			result.quotaNoticeIssued
				? { storageNotice: { scope: 'user', state: 'warn' } }
				: undefined
		);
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
	await removeUserAvatar(event.locals.db, user.id);
	return ok({ avatarUrl: null });
};
