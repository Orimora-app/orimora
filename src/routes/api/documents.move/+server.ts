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
import { moveDocument } from '#lib/server/services/document-tree.ts';

const Schema = z.object({
	id: z.string().uuid(),
	collectionId: z.string().uuid().nullable(),
	parentDocumentId: z.string().uuid().nullable(),
});

export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'document.create')) {
		return fail('Insufficient permissions', 403);
	}

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const { id, collectionId, parentDocumentId } = parsed.data;

	try {
		const result = await moveDocument(event.locals.db, toServiceActor(event), id, {
			collectionId,
			parentDocumentId,
		});
		// `null` covers all rejection reasons (cross-team target, missing doc,
		// parent in own subtree → cycle). Surface as 400 because all of these are
		// caller-induced — the move was structurally invalid, not a server miss.
		if (!result) return fail('Document not found or move would be invalid', 400);
		return ok(result);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
