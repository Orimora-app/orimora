import { error } from '@sveltejs/kit';
import { z } from 'zod';
import type { PageServerLoad } from './$types';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals, requirePageUser } from '#lib/server/api-helpers.ts';
import {
	getMaintenanceOverview,
	listMaintenanceDocuments,
} from '#lib/server/services/maintenance-overview.ts';
import {
	getGroupMaintenanceValues,
	MAINTENANCE_GROUP_MIN_MEMBERS,
} from '#lib/server/services/maintenance-groups.ts';

const FORBIDDEN = 403;
const OptionalId = z.string().uuid().optional().catch(undefined);

/**
 * The maintenance values of the team, its collections and its groups (decision E8), with
 * the documents behind them. Who sees what is decided in the service.
 */
export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requirePageUser(locals, url);
	const viewer = {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
		seesTeam: can(capabilityUserFromLocals(locals), 'settings.maintenance'),
	};
	const now = new Date();

	const overview = await getMaintenanceOverview(locals.db, viewer, now);
	if (!overview) error(FORBIDDEN, 'Not allowed to see the maintenance overview');

	const filter = {
		collectionId: OptionalId.parse(url.searchParams.get('collection') ?? undefined),
		ownerId: OptionalId.parse(url.searchParams.get('owner') ?? undefined),
		groupId: OptionalId.parse(url.searchParams.get('group') ?? undefined),
	};
	const groups = await getGroupMaintenanceValues(locals.db, viewer, now);
	const list = await listMaintenanceDocuments(locals.db, viewer, now, filter);

	return {
		overview,
		list,
		groups,
		groupMinMembers: MAINTENANCE_GROUP_MIN_MEMBERS,
		filter: {
			collectionId: filter.collectionId ?? null,
			ownerId: filter.ownerId ?? null,
			groupId: filter.groupId ?? null,
		},
		canChangeSettings: viewer.seesTeam,
	};
};
