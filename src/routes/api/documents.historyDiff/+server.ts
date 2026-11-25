/**
 * GET /api/documents.historyDiff?id=<uuid>&fromSeq=&toSeq=&view= — the diff
 * ("what changed") for one timeline entry (Option C, Phase 3): document state
 * before the burst (`fromSeq-1`) vs at its end (`toSeq`). Read-gated + team-scoped
 * in the service; the route is thin.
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
import { getTimelineDiff } from '#lib/server/services/document-history.ts';

const querySchema = z.object({
	id: z.string().uuid(),
	fromSeq: z.coerce.number().int().nonnegative(),
	toSeq: z.coerce.number().int().nonnegative(),
	view: z.enum(['lines', 'inline']).optional(),
});

export const GET: RequestHandler = async (event) => {
	requireUser(event);
	const { id, fromSeq, toSeq, view } = parseQuery(event, querySchema);
	try {
		const diff = await getTimelineDiff(
			event.locals.db,
			toServiceActor(event),
			id,
			fromSeq,
			toSeq,
			view ?? 'lines'
		);
		return ok(diff);
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
