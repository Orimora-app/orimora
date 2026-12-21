import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { resolveStartPath } from '#lib/server/services/start-page.ts';

export const load: PageServerLoad = async ({ locals }) => {
	if (locals.user) {
		redirect(303, await resolveStartPath(locals.db, locals.user));
	}
	redirect(303, '/login');
};
