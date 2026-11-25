import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getTemplateForTeam } from '#lib/server/services/templates.ts';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const load: PageServerLoad = async ({ locals, params }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	const cu = capabilityUserFromLocals(locals);
	if (!can(cu, 'template.create')) error(403, 'Insufficient permissions');

	if (!UUID_RE.test(params.id)) error(404, 'Template not found');

	const template = await getTemplateForTeam(locals.db, params.id, locals.user.teamId);
	if (!template) error(404, 'Template not found');

	return {
		template: {
			id: template.id,
			name: template.name,
			title: template.title,
			emoji: template.emoji,
			content: template.content as Record<string, unknown> | null,
		},
	};
};
