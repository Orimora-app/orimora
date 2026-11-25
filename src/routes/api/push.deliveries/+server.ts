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
import { listPushDeliveries } from '#lib/server/services/push-endpoints.ts';

/** POST /api/push.deliveries — recent delivery history (publishing.manage). */
const Schema = z.object({ endpointId: z.string().uuid().optional() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	if (!can(capabilityUserFromLocals(event.locals), 'publishing.manage')) {
		return fail('Insufficient permissions', 403);
	}
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail('Invalid request');

	const deliveries = await listPushDeliveries(event.locals.db, user.teamId, {
		endpointId: parsed.data.endpointId,
	});
	return ok({ deliveries });
};
