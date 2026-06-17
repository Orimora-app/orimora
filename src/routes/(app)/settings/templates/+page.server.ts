import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { listCollections } from '$lib/server/services/collections';
import { listTemplatesForTeam } from '$lib/server/services/templates';
import { can } from '$lib/server/policies';
import { capabilityUserFromLocals } from '$lib/server/api-helpers';

export const load: PageServerLoad = async ({ locals, depends }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	depends('app:collections');

	const teamId = locals.user.teamId;
	const [templates, collections] = await Promise.all([
		listTemplatesForTeam(locals.db, teamId),
		listCollections(locals.db, teamId),
	]);

	const cu = capabilityUserFromLocals(locals);
	return {
		templates,
		collections: collections.map((c) => ({ id: c.id, name: c.name })),
		canWrite: can(cu, 'template.create'),
	};
};
