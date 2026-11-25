import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import { getAuditExportStatus } from '#lib/server/services/audit-export.ts';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	const cu = capabilityUserFromLocals(locals);
	if (!can(cu, 'settings.audit')) redirect(303, '/settings');

	return { status: await getAuditExportStatus(locals.db) };
};
