import type { PageServerLoad } from './$types';
import { requireAuth } from '#lib/server/api-helpers.ts';
import { parsePalette, parseCustomColors } from '#lib/types/theme-palette.ts';

export const load: PageServerLoad = async (event) => {
	const { user } = requireAuth(event);

	const prefs =
		user.preferences && typeof user.preferences === 'object' && !Array.isArray(user.preferences)
			? (user.preferences as Record<string, unknown>)
			: {};

	const themeMode = prefs.theme;

	return {
		palette: parsePalette(prefs),
		customColors: parseCustomColors(prefs),
		themeMode:
			themeMode === 'light' || themeMode === 'dark' || themeMode === 'system'
				? themeMode
				: ('system' as const),
	};
};
