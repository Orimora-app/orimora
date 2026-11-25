import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, ok, fail } from '#lib/server/api-helpers.ts';
import { getTemplateForTeam } from '#lib/server/services/templates.ts';

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const id = event.url.searchParams.get('id');
	const parsed = z.string().uuid().safeParse(id);
	if (!parsed.success) {
		return fail('Invalid template id');
	}

	const row = await getTemplateForTeam(event.locals.db, parsed.data, user.teamId);
	if (!row) {
		return fail('Template not found', 404);
	}

	return ok(row);
};
