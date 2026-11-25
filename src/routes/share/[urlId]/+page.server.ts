import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getShareByUrlId } from '#lib/server/services/shares.ts';

export const load: PageServerLoad = async ({ params, locals }) => {
	const result = await getShareByUrlId(locals.db, params.urlId);

	if (!result) {
		error(404, 'Shared document not found or link expired');
	}

	return {
		document: result.document,
		share: {
			id: result.share.id,
			includeChildDocuments: result.share.includeChildDocuments,
		},
	};
};
