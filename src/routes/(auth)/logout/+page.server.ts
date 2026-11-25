import { redirect } from '@sveltejs/kit';
import { deleteSession, SESSION_COOKIE } from '#lib/server/auth/session.ts';
import { logger } from '#lib/server/logger.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	redirect(303, '/login');
};

export const actions: Actions = {
	default: async ({ locals, cookies }) => {
		if (locals.session) {
			try {
				await deleteSession(locals.db, locals.session.id);
			} catch (err) {
				logger.error('Failed to delete session on logout', { error: err });
			}
		}

		cookies.delete(SESSION_COOKIE, { path: '/' });
		redirect(303, '/login');
	},
};
