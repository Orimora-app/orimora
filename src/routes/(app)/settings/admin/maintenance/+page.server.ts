import { redirect, error, fail } from '@sveltejs/kit';
import { z } from 'zod';
import type { PageServerLoad, Actions } from './$types';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals, auditClientAddress } from '#lib/server/api-helpers.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import {
	getTeamMaintenanceHorizon,
	setTeamMaintenanceHorizon,
} from '#lib/server/services/teams.ts';
import {
	MAINTENANCE_HORIZON_MAX_DAYS,
	MAINTENANCE_HORIZON_MIN_DAYS,
} from '#lib/maintenance-state.ts';

const HorizonSchema = z.object({
	horizonDays: z.coerce
		.number()
		.int()
		.min(MAINTENANCE_HORIZON_MIN_DAYS)
		.max(MAINTENANCE_HORIZON_MAX_DAYS),
});

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	if (!can(capabilityUserFromLocals(locals), 'settings.maintenance')) {
		error(403, 'Admin access required');
	}

	const horizonDays = await getTeamMaintenanceHorizon(locals.db, locals.user.teamId);
	if (horizonDays === null) redirect(303, '/home');

	return {
		horizonDays,
		horizonBounds: { min: MAINTENANCE_HORIZON_MIN_DAYS, max: MAINTENANCE_HORIZON_MAX_DAYS },
	};
};

export const actions: Actions = {
	updateHorizon: async (event) => {
		const { locals, request } = event;
		if (!locals.user?.teamId) redirect(303, '/onboarding');
		if (!can(capabilityUserFromLocals(locals), 'settings.maintenance')) {
			return fail(403, { horizonError: 'forbidden' as const });
		}
		const parsed = HorizonSchema.safeParse(Object.fromEntries(await request.formData()));
		if (!parsed.success) return fail(400, { horizonError: 'invalid' as const });

		const teamId = locals.user.teamId;
		const change = await setTeamMaintenanceHorizon(locals.db, teamId, parsed.data.horizonDays);
		if (!change) return fail(404, { horizonError: 'invalid' as const });

		if (change.previousDays !== change.days) {
			await auditBestEffort(locals.db, {
				teamId,
				actorId: locals.user.id,
				action: 'team.maintenance.change',
				resourceType: 'team',
				resourceId: teamId,
				metadata: { previousHorizonDays: change.previousDays, horizonDays: change.days },
				ipAddress: auditClientAddress(event),
			});
		}
		return { horizonSuccess: true };
	},
};
