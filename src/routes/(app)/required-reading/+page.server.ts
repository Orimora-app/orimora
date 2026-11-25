import type { PageServerLoad } from './$types';
import { requirePageUser } from '#lib/server/api-helpers.ts';
import { getUserRequiredReading } from '#lib/server/services/required-documents.ts';

export const load: PageServerLoad = async ({ locals, url, depends }) => {
	depends('app:required-reading');
	const user = requirePageUser(locals, url);
	const reading = await getUserRequiredReading(
		locals.db,
		user.id,
		user.teamId,
		user.isSystemAdmin ?? false
	);
	return { reading };
};
