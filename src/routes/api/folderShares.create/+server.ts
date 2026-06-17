import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { createFolderShare } from '$lib/server/services/folder-connections';
import { FOLDER_CONNECTION_SERVICE_TYPES } from '$lib/server/db/schema';

/**
 * POST /api/folderShares.create — create a folder share (mints a read-only,
 * published-only key scoped to the collection). Two-level authorization
 * (capability `collection.share` + `write` on the collection) is enforced inside
 * the service via `assertResourceAccess`; the raw token is returned ONCE.
 */
const Schema = z.object({
	collectionId: z.string().uuid(),
	serviceType: z.enum(FOLDER_CONNECTION_SERVICE_TYPES),
});

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const share = await createFolderShare(event.locals.db, toServiceActor(event), parsed.data);
		return ok(share, 201);
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
