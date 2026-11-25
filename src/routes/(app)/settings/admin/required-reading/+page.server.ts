import { redirect, error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getAdminRequiredDocuments } from '#lib/server/services/required-documents.ts';
import { groups } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');
	const cu = capabilityUserFromLocals(locals);
	if (!can(cu, 'settings.required_reading')) error(403, 'Admin access required');

	const teamId = locals.user.teamId;

	const [requiredDocs, teamGroups] = await Promise.all([
		getAdminRequiredDocuments(locals.db, teamId),
		locals.db
			.select({ id: groups.id, name: groups.name })
			.from(groups)
			.where(eq(groups.teamId, teamId)),
	]);

	return { requiredDocs, teamGroups };
};
