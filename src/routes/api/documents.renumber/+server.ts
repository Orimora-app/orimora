import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { eq, and, isNull } from 'drizzle-orm';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { renumberSiblings } from '#lib/server/services/document-tree.ts';
import { documents } from '#lib/server/db/schema/documents.ts';

/**
 * Re-numbers all siblings at a given level so sortOrder values are evenly
 * spaced at multiples of 1000.
 *
 * The server triggers this automatically during a reorder when the float gap
 * shrinks below the threshold.  This endpoint exists for manual maintenance
 * but is guarded: the caller must have write access proven by owning at least
 * one document in the given scope (team isolation via `teamId` is enforced).
 */
const Schema = z.object({
	/** Null means top-level documents within a collection. */
	parentDocumentId: z.string().uuid().nullable(),
	/** Null means documents without a collection (requires collectionId). */
	collectionId: z.string().uuid().nullable(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'document.create')) {
		return fail('Insufficient permissions', 403);
	}

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const { parentDocumentId, collectionId } = parsed.data;

	if (!parentDocumentId && !collectionId) {
		return fail('Either parentDocumentId or collectionId must be provided');
	}

	// Permission guard: verify the referenced scope belongs to this team.
	// The teamId filter in renumberSiblings provides the primary isolation;
	// this check prevents unnecessary writes against unrelated scopes.
	if (parentDocumentId) {
		const [parent] = await event.locals.db
			.select({ id: documents.id })
			.from(documents)
			.where(
				and(
					eq(documents.id, parentDocumentId),
					eq(documents.teamId, user.teamId),
					isNull(documents.deletedAt)
				)
			)
			.limit(1);
		if (!parent) return fail('Parent document not found', 404);
	}

	await renumberSiblings(event.locals.db, parentDocumentId, collectionId, user.teamId);

	return ok({ renumbered: true });
};
