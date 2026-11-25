/**
 * POST /api/documents.checkpoint.delete { checkpointId } — remove a checkpoint
 * label (history untouched; Option C, Phase 4). Write-gated in the service.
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
import { deleteCheckpoint } from '#lib/server/services/document-checkpoints.ts';

const Schema = z.object({ checkpointId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	try {
		await deleteCheckpoint(event.locals.db, toServiceActor(event), parsed.data.checkpointId);
		return ok({ deleted: true });
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
