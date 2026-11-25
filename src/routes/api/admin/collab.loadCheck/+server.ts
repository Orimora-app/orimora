import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, ok, fail, capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { findUnloadableDocuments } from '#lib/server/collaboration/collab-load-check.ts';

/**
 * POST /api/admin/collab.loadCheck
 *
 * Lists the team's documents the editor could not open for editing (their
 * stored body does not convert). Reads only; team admins.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	if (!can(capabilityUserFromLocals(event.locals), 'settings.team_edit')) {
		return fail('Admin access required', 403);
	}
	return ok(await findUnloadableDocuments(event.locals.db, user.teamId));
};
