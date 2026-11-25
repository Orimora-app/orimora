import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { listWebhooks } from '#lib/server/services/webhooks.ts';

export const GET: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'developer.webhook')) return fail('Insufficient permissions', 403);
	const data = await listWebhooks(event.locals.db, user.teamId);
	return ok({ data });
};
