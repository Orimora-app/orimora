import type { RequestHandler } from './$types';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { getOpenRequiredDocuments } from '#lib/server/services/required-documents.ts';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);

	// Required reading is scoped by team / groups (Option A) — no role argument.
	const docs = await getOpenRequiredDocuments(
		event.locals.db,
		user.id,
		user.teamId,
		user.isSystemAdmin ?? false
	);

	return ok(docs);
};
