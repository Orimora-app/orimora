import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { listCollectionsVisibleTo } from '#lib/server/services/collections.ts';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const db = event.locals.db;
	const result = await listCollectionsVisibleTo(db, {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
	});
	return ok(result);
};
