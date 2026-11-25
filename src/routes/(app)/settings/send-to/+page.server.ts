import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { listPushEndpoints, listPushDeliveries } from '#lib/server/services/push-endpoints.ts';

/**
 * "Senden an" endpoint management. Gated on `publishing.manage` (admin) — the
 * same capability that gates publishing-channel management.
 */
export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	if (!can(capabilityUserFromLocals(locals), 'publishing.manage')) {
		error(403, 'Insufficient permissions');
	}

	const [endpoints, deliveries] = await Promise.all([
		listPushEndpoints(locals.db, locals.user.teamId),
		listPushDeliveries(locals.db, locals.user.teamId, { limit: 50 }),
	]);

	return { endpoints, deliveries };
};
