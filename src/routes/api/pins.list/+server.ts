import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { listPins } from '#lib/server/services/pins.ts';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const result = await listPins(event.locals.db, user.id, user.teamId);
	return ok(result);
};
