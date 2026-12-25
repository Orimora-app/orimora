import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { listAuditEvents } from '#lib/server/services/audit.ts';
import { getAuditWriteFailures } from '#lib/server/services/audit-write-failures.ts';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';

export const load: PageServerLoad = async ({ locals }) => {
	const cu = capabilityUserFromLocals(locals);
	if (!locals.user?.teamId || !can(cu, 'settings.audit')) {
		error(403, 'Admin access required');
	}

	const [events, writeFailures] = await Promise.all([
		listAuditEvents(locals.db, locals.user.teamId, { limit: 100 }),
		getAuditWriteFailures(locals.user.teamId),
	]);

	return { events, writeFailures };
};
