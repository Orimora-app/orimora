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
import { listGitMirrorConnections } from '$lib/server/services/folder-git-mirror';

/**
 * POST /api/folderConnections.gitMirror.list — a collection's git-mirror
 * connections (no secret; repoUrl + status only). Same two-level auth as create.
 */
const Schema = z.object({ collectionId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail('Invalid collection ID');

	try {
		const connections = await listGitMirrorConnections(
			event.locals.db,
			toServiceActor(event),
			parsed.data.collectionId
		);
		return ok({ connections });
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
