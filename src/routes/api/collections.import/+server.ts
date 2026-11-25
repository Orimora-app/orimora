import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireUser, ok, fail } from '#lib/server/api-helpers.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { importCollectionFromZip } from '#lib/server/services/collection-zip.ts';

export const config = { bodySizeLimit: 32 * 1024 * 1024 }; // 32 MB

const collectionIdSchema = z.string().uuid('collectionId must be a valid UUID');

// F-03-011 — ZIP import: 30 MB body, fan-out to many DB writes + filesystem
// extraction. Tight bucket — single-digit imports per minute is the realistic
// human cap.
const IMPORT_RATE_LIMIT_MAX = 5;
const IMPORT_RATE_LIMIT_WINDOW_SEC = 60;

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);

	const limit = await checkRateLimit(`import:collection:${user.id}`, {
		max: IMPORT_RATE_LIMIT_MAX,
		window: IMPORT_RATE_LIMIT_WINDOW_SEC,
	});
	if (!limit.allowed) {
		return fail(
			`Import rate limit exceeded. Max ${IMPORT_RATE_LIMIT_MAX} imports per minute.`,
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
	const collectionIdRaw = formData.get('collectionId');

	if (!(file instanceof File)) return fail('Missing file field', 400);
	const collectionIdParsed = collectionIdSchema.safeParse(collectionIdRaw);
	if (!collectionIdParsed.success) {
		return fail(
			`Invalid collectionId: ${collectionIdParsed.error.issues[0]?.message ?? 'expected UUID'}`,
			400
		);
	}
	const collectionId = collectionIdParsed.data;

	const ext = file.name.toLowerCase();
	if (!ext.endsWith('.zip')) return fail('Only ZIP files are accepted', 415);
	if (file.size === 0) return fail('File is empty', 400);
	if (file.size > 30 * 1024 * 1024) return fail('File exceeds 30 MB limit', 413);

	const buffer = Buffer.from(await file.arrayBuffer());

	try {
		const result = await importCollectionFromZip(
			event.locals.db,
			user.teamId,
			user.id,
			collectionId,
			buffer
		);

		return ok(result);
	} catch (err) {
		return fail(err instanceof Error ? err.message : 'Import failed', 422);
	}
};
