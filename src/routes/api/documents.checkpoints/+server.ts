/**
 * GET /api/documents.checkpoints?id=<uuid> — named checkpoints for a document,
 * newest first (Option C, Phase 4). Read-gated in the service.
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
import { listCheckpoints } from '#lib/server/services/document-checkpoints.ts';

const querySchema = z.object({ id: z.string().uuid() });

export const GET: RequestHandler = async (event) => {
	requireUser(event);
	const { id } = parseQuery(event, querySchema);
	try {
		const checkpoints = await listCheckpoints(event.locals.db, toServiceActor(event), id);
		return ok(checkpoints);
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
