import type { PageServerLoad } from './$types';
import { error } from '@sveltejs/kit';
import { listLlmConfigs, listImageConfigs } from '#lib/server/services/llm-configs.ts';
import {
	AI_PROVIDERS,
	TEXT_PROVIDERS,
	IMAGE_PROVIDERS,
} from '#lib/server/db/schema/llm-configs.ts';

export const load: PageServerLoad = async ({ locals }) => {
	const { user, db } = locals;
	if (!user?.teamId) throw error(403, 'No workspace');

	const [textConfigs, imageConfigs] = await Promise.all([
		listLlmConfigs(db, user.teamId),
		listImageConfigs(db, user.teamId),
	]);

	return {
		// Backwards-compatible alias used by the existing UI section
		configs: textConfigs,
		textConfigs,
		imageConfigs,
		availableProviders: AI_PROVIDERS,
		textProviders: TEXT_PROVIDERS,
		imageProviders: IMAGE_PROVIDERS,
	};
};
