import type { RequestHandler } from '@sveltejs/kit';
import {
	requireUser,
	parseQuery,
	toServiceActor,
	mapAccessDeniedError,
	fail,
} from '$lib/server/api-helpers';
import {
	buildCollectionMarkdownZip,
	buildCollectionHtmlZip,
} from '$lib/server/services/collection-zip';
import { z } from 'zod';

const querySchema = z.object({
	id: z.string().uuid(),
	format: z.enum(['zip', 'html']).default('zip'),
});

/**
 * Internal Cookie-Session collection export (F-04-008 cross-cut).
 *
 * Authorisation is delegated entirely to the service layer's
 * `assertResourceAccess('read')` — no separate `findCollection`
 * pre-check is needed (and would in fact be incorrect: it would leak
 * existence of restricted collections via `404 Not found` vs.
 * `403 Access denied`, which the central `mapAccessDeniedError` mapper
 * normalises consistently to `404` for the NOT_FOUND class to prevent
 * cross-team enumeration).
 */
export const GET: RequestHandler = async (event) => {
	requireUser(event);
	const { id, format } = parseQuery(event, querySchema);
	const actor = toServiceActor(event);

	try {
		const { filename, body } =
			format === 'html'
				? await buildCollectionHtmlZip(event.locals.db, actor, id)
				: await buildCollectionMarkdownZip(event.locals.db, actor, id);

		return new Response(Buffer.from(body), {
			headers: {
				'Content-Type': 'application/zip',
				'Content-Disposition': `attachment; filename="${filename}"`,
			},
		});
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
