import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, ok, fail, capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { listPushEndpoints } from '#lib/server/services/push-endpoints.ts';

/**
 * POST /api/push.endpoints.list — list the team's push endpoints (no secrets).
 * Readable by holders of `document.send` (to pick a target) OR `publishing.manage`
 * (to manage). Sanitized output never includes the signing secret.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const cu = capabilityUserFromLocals(event.locals);
	if (!can(cu, 'document.send') && !can(cu, 'publishing.manage')) {
		return fail('Insufficient permissions', 403);
	}
	const endpoints = await listPushEndpoints(event.locals.db, user.teamId);
	return ok({ endpoints });
};
