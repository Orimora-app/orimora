import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { listCollectionsVisibleTo } from '#lib/server/services/collections.ts';
import { listTemplatesForTeam } from '#lib/server/services/templates.ts';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';

export const load: PageServerLoad = async ({ locals, depends }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	depends('app:collections');

	const teamId = locals.user.teamId;
	const [templates, collections] = await Promise.all([
		listTemplatesForTeam(locals.db, teamId),
		listCollectionsVisibleTo(locals.db, {
			userId: locals.user.id,
			teamId,
			isSystemAdmin: locals.user.isSystemAdmin ?? false,
		}),
	]);

	const cu = capabilityUserFromLocals(locals);
	return {
		templates,
		collections: collections.map((c) => ({ id: c.id, name: c.name })),
		canWrite: can(cu, 'template.create'),
	};
};
