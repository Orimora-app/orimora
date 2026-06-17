import type { RequestHandler } from '@sveltejs/kit';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
	logAuditFromEvent,
} from '$lib/server/api-helpers';
import { deleteComment } from '$lib/server/services/comments';
import { z } from 'zod';

const schema = z.object({ id: z.string().uuid() });

/**
 * The previous route-level Cap-Check (`comment.delete_any`) was redundant —
 * the service distinguishes owner-bypass from `_any`-cap internally. Removing
 * the route gate avoids the prior bug where a non-owner WITHOUT cap could
 * still reach `deleteComment` (auth was checked, cap was never asserted by
 * the route, only passed as `isAdmin` flag). Single-source-of-truth now lives
 * in the service.
 */
export const POST: RequestHandler = async (event) => {
	requireAuth(event);
	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const deleted = await deleteComment(event.locals.db, toServiceActor(event), parsed.data.id);
		if (!deleted) return fail('Comment not found', 404);
		await logAuditFromEvent(event, {
			action: 'comment.delete',
			resourceType: 'comment',
			resourceId: parsed.data.id,
		});
		return ok({ success: true });
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
