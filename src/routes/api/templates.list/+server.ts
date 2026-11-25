import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { listTemplatesForTeam } from '#lib/server/services/templates.ts';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const rows = await listTemplatesForTeam(event.locals.db, user.teamId);
	return ok(rows);
};
