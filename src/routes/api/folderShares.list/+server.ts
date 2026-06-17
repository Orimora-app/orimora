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
import { listFolderShares } from '$lib/server/services/folder-connections';

/**
 * POST /api/folderShares.list — list a collection's active folder shares
 * (no token, prefix only). Same two-level auth as create, enforced in the service.
 */
const Schema = z.object({ collectionId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const shares = await listFolderShares(
			event.locals.db,
			toServiceActor(event),
			parsed.data.collectionId
		);
		return ok({ shares });
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
