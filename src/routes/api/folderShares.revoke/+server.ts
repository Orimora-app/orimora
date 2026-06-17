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
import { revokeFolderShare } from '$lib/server/services/folder-connections';

/**
 * POST /api/folderShares.revoke — revoke a folder share (kills the backing key +
 * removes the connection). Same two-level auth as create, enforced in the service.
 */
const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail('Invalid folder share ID');

	try {
		await revokeFolderShare(event.locals.db, toServiceActor(event), parsed.data.id);
		return ok({ id: parsed.data.id });
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
