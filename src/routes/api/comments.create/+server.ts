import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
	logAuditFromEvent,
} from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { createComment, createCommentSchema } from '$lib/server/services/comments';
import { dispatchCommentNotifications } from '$lib/server/services/notify';

/**
 * Route-level cap check stays as defense-in-depth (ADR 0003 § 7) — the
 * service ALSO enforces `document.create` via `assertResourceAccess`. Both
 * gates can be removed together once every comments mutator on this route
 * has been migrated.
 */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'document.create')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = createCommentSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const db = event.locals.db;
	try {
		const comment = await createComment(db, toServiceActor(event), parsed.data);

		void dispatchCommentNotifications(db, {
			documentId: parsed.data.documentId,
			teamId: user.teamId,
			actorId: user.id,
			actorLabel: user.name?.trim() || user.email,
			commentId: comment.id,
			parentCommentId: parsed.data.parentCommentId ?? null,
		});

		await logAuditFromEvent(event, {
			action: 'comment.create',
			resourceType: 'comment',
			resourceId: comment.id,
			metadata: { documentId: parsed.data.documentId },
		});

		return ok(comment, 201);
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
