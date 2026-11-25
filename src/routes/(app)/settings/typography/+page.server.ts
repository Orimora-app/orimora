import type { PageServerLoad } from './$types';
import { requireAuth } from '#lib/server/api-helpers.ts';
import { parseTypographyPrefs } from '#lib/types/typography.ts';

export const load: PageServerLoad = async (event) => {
	const { user } = requireAuth(event);

	const prefs =
		user.preferences && typeof user.preferences === 'object' && !Array.isArray(user.preferences)
			? (user.preferences as Record<string, unknown>)
			: {};

	return {
		typographyPrefs: parseTypographyPrefs(prefs),
	};
};
