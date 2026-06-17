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
import { toggleAutoSend } from '$lib/server/services/push-endpoints';

/**
 * POST /api/push.toggleAutoSend — opt a document in/out of auto-on-publish for an
 * endpoint. Same two-level auth as push.send, enforced in the service.
 */
const Schema = z.object({
	documentId: z.string().uuid(),
	endpointId: z.string().uuid(),
	enabled: z.boolean(),
});

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		await toggleAutoSend(
			event.locals.db,
			toServiceActor(event),
			parsed.data.documentId,
			parsed.data.endpointId,
			parsed.data.enabled
		);
		return ok({ enabled: parsed.data.enabled });
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
