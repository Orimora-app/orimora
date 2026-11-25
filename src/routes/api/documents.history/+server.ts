/**
 * GET /api/documents.history?id=<uuid> — the collaborative blame/timeline for a
 * document (Option C, Phase 3): author-burst entries, newest first. Read-gated +
 * team-scoped in the service (assertResourceAccess 'read'); the route is thin.
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseQuery,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { getDocumentTimeline } from '#lib/server/services/document-history.ts';

const querySchema = z.object({ id: z.string().uuid() });

export const GET: RequestHandler = async (event) => {
	requireUser(event);
	const { id } = parseQuery(event, querySchema);
	try {
		const timeline = await getDocumentTimeline(event.locals.db, toServiceActor(event), id);
		return ok(timeline);
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
