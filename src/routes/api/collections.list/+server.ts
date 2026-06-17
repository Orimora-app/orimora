import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '$lib/server/api-helpers';
import { listCollections } from '$lib/server/services/collections';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const db = event.locals.db;
	const result = await listCollections(db, user.teamId);
	return ok(result);
};
