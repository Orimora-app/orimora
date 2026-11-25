/**
 * POST /api/documents.checkpoint.create { documentId, label } — name a restorable
 * milestone in the history (Option C, Phase 4). Write-gated in the service.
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
import { createCheckpoint } from '#lib/server/services/document-checkpoints.ts';

const Schema = z.object({ documentId: z.string().uuid(), label: z.string().min(1).max(200) });

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	try {
		const cp = await createCheckpoint(
			event.locals.db,
			toServiceActor(event),
			parsed.data.documentId,
			parsed.data.label
		);
		return ok({ id: cp.id, label: cp.label, atSeq: cp.atSeq, createdAt: cp.createdAt }, 201);
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
