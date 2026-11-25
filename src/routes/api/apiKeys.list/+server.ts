import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { listApiKeys } from '#lib/server/services/api-keys.ts';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const keys = await listApiKeys(event.locals.db, user.id, user.teamId);
	return ok({ data: keys });
};
