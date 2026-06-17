import type { RequestHandler } from '@sveltejs/kit';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { updateComment, updateCommentSchema } from '$lib/server/services/comments';

export const POST: RequestHandler = async (event) => {
	requireAuth(event);
	const body = await parseBody(event);
	const parsed = updateCommentSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const comment = await updateComment(
			event.locals.db,
			toServiceActor(event),
			parsed.data.id,
			parsed.data.content
		);
		if (!comment) return fail('Comment not found or not yours', 404);
		return ok(comment);
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
