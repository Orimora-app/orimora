import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { listGroups } from '#lib/server/services/groups.ts';

/** Returns all groups for the current team — lightweight list for selects/dropdowns. */
export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const groupList = await listGroups(event.locals.db, user.teamId);
	return ok(
		groupList.map((g) => ({
			id: g.id,
			name: g.name,
			color: g.color,
			isSystem: g.isSystem,
		}))
	);
};
