import { redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { getPreferences, updatePreferences } from '$lib/server/services/notifications';
import type { NotificationType } from '$lib/server/db/schema';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	const prefs = await getPreferences(locals.db, locals.user.id);
	return {
		notifPrefs: {
			inApp: prefs.inApp,
			email: prefs.email,
			// F-21-009: web-push is its own channel, independent of in-app.
			webPush: prefs.webPush,
			// F-21-004: getPreferences now returns a real array (jsonb column).
			mutedTypes: prefs.mutedTypes,
		},
	};
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		if (!locals.user?.id) return { error: 'Unauthorized' };
		const formData = await request.formData();

		const inApp = formData.get('inApp') === 'true';
		const email = formData.get('email') === 'true';
		const webPush = formData.get('webPush') === 'true';
		const mutedRaw = formData.getAll('mutedTypes') as string[];

		await updatePreferences(locals.db, locals.user.id, {
			inApp,
			email,
			webPush,
			mutedTypes: mutedRaw as NotificationType[],
		});
		return { success: true };
	},
};
