import type { RequestHandler } from '@sveltejs/kit';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { listComments } from '#lib/server/services/comments.ts';
import { z } from 'zod';

const schema = z.object({ documentId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireAuth(event);
	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const data = await listComments(
			event.locals.db,
			toServiceActor(event),
			parsed.data.documentId
		);
		return ok(data);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
