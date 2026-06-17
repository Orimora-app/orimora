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
import { listAutoSendEndpointIds } from '$lib/server/services/push-endpoints';

/**
 * POST /api/push.autoSends.list — endpoint ids a document is opted into for
 * auto-on-publish (drives the modal toggles). Two-level auth (document.send +
 * read on the document) is enforced in the service — capability alone would be
 * an IDOR (PR-M-1).
 */
const Schema = z.object({ documentId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail('Invalid request');

	try {
		const endpointIds = await listAutoSendEndpointIds(
			event.locals.db,
			toServiceActor(event),
			parsed.data.documentId
		);
		return ok({ endpointIds });
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
