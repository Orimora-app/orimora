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
import { sendDocumentToEndpoint } from '$lib/server/services/push-endpoints';

/**
 * POST /api/push.send — manually send a document to a push endpoint. Two-level
 * auth (document.send + read on the document) is enforced in the service; the
 * delivery is queued (not awaited).
 */
const Schema = z.object({ documentId: z.string().uuid(), endpointId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		await sendDocumentToEndpoint(
			event.locals.db,
			toServiceActor(event),
			parsed.data.documentId,
			parsed.data.endpointId
		);
		return ok({ queued: true });
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
