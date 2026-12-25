/**
 * The explicit review confirmation ("still correct") of a document: design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, Stufe 1.
 *
 * It lives next to the Body-Command Port because of one rule: save first, then
 * confirm. Editor changes are stored with a delay, so the confirmation runs
 * under the document's save mutex and has pending editor changes committed
 * first. Otherwise someone would confirm an older state than the one on their
 * screen. The body itself is never written here.
 */
import type { Server } from '@hocuspocus/server';
import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { assertResourceAccess, type ServiceActor } from '#lib/server/services/access-control.ts';
import {
	recordDocumentReview,
	type DocumentReviewReceipt,
} from '#lib/server/services/document-maintenance.ts';
import { ValidationError } from '#lib/server/errors.ts';
import { redactDbError } from './db-error';
import { getCollaborationServer } from './hocuspocus';
import { settleEditorChanges } from './port-commit';

export interface ConfirmReviewOptions {
	/** The collaboration authority; tests inject one bound to their transaction. */
	server?: Server;
	/** The moment of the confirmation; defaults to now. */
	now?: Date;
}

/**
 * Confirms the stored state of a document as still correct, in the name of
 * `actor`. Requires write access to this document. Returns `null` for a
 * document that is missing or in the trash.
 *
 * Callers are sessions only (decision E1): a confirmation means a person had
 * the text in front of them. The route refuses other credentials.
 */
export async function confirmDocumentReview(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	opts?: ConfirmReviewOptions
): Promise<DocumentReviewReceipt | null> {
	await assertResourceAccess(db, actor, { kind: 'document', id: documentId }, 'write', {
		capability: 'document.create',
	});

	// Like the Body-Command Port: no connection for a document that is not there.
	const [currentRow] = await db
		.select({ deletedAt: documents.deletedAt })
		.from(documents)
		.where(and(eq(documents.id, documentId), eq(documents.teamId, actor.teamId)))
		.limit(1);
	if (!currentRow || currentRow.deletedAt) return null;

	const server = opts?.server ?? getCollaborationServer();
	const conn = await server.hocuspocus.openDirectConnection(documentId);
	try {
		const live = conn.document;
		if (!live) throw new ValidationError('Document could not be opened for confirmation');

		return await live.saveMutex.runExclusive(async () => {
			await settleEditorChanges(db, actor.teamId, documentId, live);
			try {
				return await recordDocumentReview(db, {
					documentId,
					teamId: actor.teamId,
					reviewerUserId: actor.userId,
					at: opts?.now ?? new Date(),
				});
			} catch (err) {
				// Nothing of a failed query leaves the body write path raw.
				throw redactDbError('Review confirmation', err);
			}
		});
	} finally {
		await conn.disconnect();
	}
}
