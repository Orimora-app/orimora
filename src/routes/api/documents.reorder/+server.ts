import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { reorderDocument } from '#lib/server/services/document-tree.ts';

const Schema = z.object({
	/** The document being moved. */
	id: z.string().uuid(),
	/**
	 * The reference document:
	 * - before/after → must be a sibling of `id`
	 * - into         → the new parent; `id` is appended as last child
	 */
	targetId: z.string().uuid(),
	position: z.enum(['before', 'after', 'into']),
});

export const POST: RequestHandler = async (event) => {
	// Reordering is a tree-mutation, not a read — gate behind document.create as a
	// fast-fail (viewers have no doc-write capability). The BINDING authz (capability
	// + per-resource ACL on `id`) lives in the service via assertResourceAccess (D-1).
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'document.create')) {
		return fail('Insufficient permissions', 403);
	}

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const { id, targetId, position } = parsed.data;

	if (id === targetId) return fail('Cannot reorder a document relative to itself');

	try {
		const result = await reorderDocument(
			event.locals.db,
			toServiceActor(event),
			id,
			targetId,
			position
		);
		if (!result) {
			const msg =
				parsed.data.position === 'into'
					? 'Cannot move document into its own descendant'
					: 'Document not found or target is not a sibling';
			return fail(msg, 404);
		}
		return ok(result);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
