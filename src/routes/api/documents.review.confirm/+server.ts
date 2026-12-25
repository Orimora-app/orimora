/**
 * POST /api/documents.review.confirm { documentId } — confirm that a document
 * is still correct without changing it (maintenance state, Stufe 1).
 * Write-gated in the service. Sessions only (decision E1).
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
	logAuditFromEvent,
} from '#lib/server/api-helpers.ts';
import { confirmDocumentReview } from '#lib/server/collaboration/document-review-service.ts';
import { getDocumentMaintenance } from '#lib/server/services/document-maintenance.ts';

const Schema = z.object({ documentId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	// A confirmation means a person had the text in front of them. API keys do
	// not resolve on this path today; this keeps it that way if that changes.
	if (event.locals.apiKey) return fail('Review confirmation requires a session', 403);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	try {
		const receipt = await confirmDocumentReview(
			event.locals.db,
			toServiceActor(event),
			parsed.data.documentId
		);
		if (!receipt) return fail('Document not found', 404);
		await logAuditFromEvent(event, {
			action: 'document.review.confirm',
			resourceType: 'document',
			resourceId: receipt.documentId,
			metadata: {
				reviewId: receipt.id,
				contentHash: receipt.contentHash,
				bodyVersion: receipt.bodyVersion,
				atSeq: receipt.atSeq,
			},
		});
		return ok(
			{
				id: receipt.id,
				reviewedAt: receipt.reviewedAt,
				atSeq: receipt.atSeq,
				bodyVersion: receipt.bodyVersion,
				// The state as it is now, so the page can show it without a reload.
				maintenance: await getDocumentMaintenance(
					event.locals.db,
					receipt.documentId,
					toServiceActor(event).teamId
				),
			},
			201
		);
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
