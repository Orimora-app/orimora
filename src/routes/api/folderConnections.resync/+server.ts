import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { requestGitMirrorResync } from '#lib/server/services/folder-git-mirror.ts';

/**
 * POST /api/folderConnections.resync — trigger an immediate full git-mirror sync
 * for a folder connection. Two-level auth (collection.share + write on the
 * connection's collection) is enforced in the service; the sync is queued.
 */
const Schema = z.object({ connectionId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail('Invalid connection ID');

	try {
		await requestGitMirrorResync(
			event.locals.db,
			toServiceActor(event),
			parsed.data.connectionId
		);
		return ok({ queued: true });
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
