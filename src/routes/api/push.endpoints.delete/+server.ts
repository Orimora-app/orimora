import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseBody,
	ok,
	fail,
	capabilityUserFromLocals,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { deletePushEndpoint } from '#lib/server/services/push-endpoints.ts';

/** POST /api/push.endpoints.delete — delete a push endpoint (publishing.manage). */
const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	if (!can(capabilityUserFromLocals(event.locals), 'publishing.manage')) {
		return fail('Insufficient permissions', 403);
	}
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail('Invalid endpoint ID');

	const deleted = await deletePushEndpoint(event.locals.db, user.teamId, parsed.data.id, user.id);
	if (!deleted) return fail('Endpoint not found', 404);
	return ok({ id: parsed.data.id });
};
