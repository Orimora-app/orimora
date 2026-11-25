import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { toggleReaction, toggleReactionSchema } from '#lib/server/services/reactions.ts';
import { canReadDocument } from '#lib/server/services/access-control.ts';
import { comments, documents } from '#lib/server/db/schema/index.ts';
import { and, eq } from 'drizzle-orm';

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = toggleReactionSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	// A3-M-18: reactions previously had neither a capability nor a resource
	// check. Gate on the reacted comment's document via the restricted-collection
	// read model — and reject a cross-team commentId with a generic 404.
	const [target] = await event.locals.db
		.select({
			id: documents.id,
			collectionId: documents.collectionId,
			createdById: documents.createdById,
		})
		.from(comments)
		.innerJoin(
			documents,
			and(eq(documents.id, comments.documentId), eq(documents.teamId, user.teamId))
		)
		.where(and(eq(comments.id, parsed.data.commentId), eq(comments.teamId, user.teamId)))
		.limit(1);
	if (!target) return fail('Comment not found', 404);

	const readable = await canReadDocument(
		event.locals.db,
		{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		target
	);
	if (!readable) return fail('Comment not found', 404);

	const result = await toggleReaction(
		event.locals.db,
		user.teamId,
		user.id,
		parsed.data.commentId,
		parsed.data.emoji
	);
	return ok(result);
};
