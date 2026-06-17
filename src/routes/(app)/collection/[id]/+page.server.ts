import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Legacy / bookmark URLs: open collection context on the search page. */
export const load: PageServerLoad = async ({ params }) => {
	redirect(303, `/search?collectionId=${encodeURIComponent(params.id)}`);
};
