/**
 * POST /api/documents.historyRestore — restore a document's body to a past state
 * from the collaborative history (Option C, Phase 4), either to a named checkpoint
 * or an arbitrary history position. Append-only merge into the live doc (a new
 * 'restore' update); write-gated in the service. Distinct from documents.restore
 * (which un-trashes a document / rolls back a legacy revision). Body is one of:
 *   { checkpointId }        — restore to a named checkpoint
 *   { documentId, toSeq }   — restore to a history position
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import {
	restoreToCheckpoint,
	restoreDocumentToSeq,
} from '#lib/server/services/document-checkpoints.ts';

const Schema = z.union([
	z.object({ checkpointId: z.string().uuid() }),
	z.object({ documentId: z.string().uuid(), toSeq: z.number().int().nonnegative() }),
]);

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const actor = toServiceActor(event);
		const result =
			'checkpointId' in parsed.data
				? await restoreToCheckpoint(event.locals.db, actor, parsed.data.checkpointId)
				: await restoreDocumentToSeq(
						event.locals.db,
						actor,
						parsed.data.documentId,
						parsed.data.toSeq
					);
		if (result === null) return fail('Nothing to restore at that point', 404);
		return ok({ restored: true });
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
