import { redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import {
	getResolvedPreferences,
	updateChannelPreferences,
} from '#lib/server/services/notifications.ts';
import {
	ALL_NOTIFICATION_TYPES,
	type NotificationMatrix,
} from '#lib/server/services/notification-defaults.ts';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	// The resolved matrix is exactly what the send path gates on, so the rendered
	// switches are, by construction, the effective send decision (N-2).
	const matrix = await getResolvedPreferences(locals.db, locals.user.id);
	return { matrix };
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		if (!locals.user?.id) return { error: 'Unauthorized' };
		const formData = await request.formData();

		// Rebuild the full matrix from the checkbox grid. Checkbox-only contract:
		// a present `ch:<type>:<channel>=true` means on, absent means off — so the
		// saved state is exactly what the user sees (no hidden default leakage).
		const matrix = {} as NotificationMatrix;
		for (const type of ALL_NOTIFICATION_TYPES) {
			matrix[type] = {
				inApp: formData.get(`ch:${type}:inApp`) === 'true',
				email: formData.get(`ch:${type}:email`) === 'true',
				webPush: formData.get(`ch:${type}:webPush`) === 'true',
			};
		}
		// Defensive: an empty/garbled POST must never silently wipe everything to
		// "all off" — if not a single known field came through, treat as a no-op.
		const anyFieldPresent = ALL_NOTIFICATION_TYPES.some(
			(t) =>
				formData.has(`ch:${t}:inApp`) ||
				formData.has(`ch:${t}:email`) ||
				formData.has(`ch:${t}:webPush`)
		);
		if (!anyFieldPresent) {
			// A broken/empty POST must not silently mute the user — guarded no-op.
			return { error: 'No preferences submitted.' };
		}

		await updateChannelPreferences(locals.db, locals.user.id, matrix);
		return { success: true };
	},
};
