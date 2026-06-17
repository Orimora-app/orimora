import type { RequestHandler } from '@sveltejs/kit';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { resolveThread, unresolveThread } from '$lib/server/services/comments';
import { z } from 'zod';

const schema = z.object({
	id: z.string().uuid(),
	resolved: z.boolean(),
});

export const POST: RequestHandler = async (event) => {
	requireAuth(event);
	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const actor = toServiceActor(event);
		const comment = parsed.data.resolved
			? await resolveThread(event.locals.db, actor, parsed.data.id)
			: await unresolveThread(event.locals.db, actor, parsed.data.id);

		if (!comment) return fail('Root comment not found', 404);
		return ok(comment);
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
