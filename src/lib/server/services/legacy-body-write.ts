/**
 * The body writer for documents that are not collaborative: no row in
 * `yjs_documents`. Only the standalone stdio MCP process uses it, because it
 * runs outside the process that holds the collaboration server and cannot go
 * through the Body-Command Port.
 *
 * Whether a document is collaborative is decided inside the transaction, with
 * the document row locked like `commitBody` locks it: checked earlier, an editor
 * opening the document in between would create the Yjs state and this write
 * would overwrite the projection of it.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { documents, yjsDocuments } from '#lib/server/db/schema/index.ts';
import { DomainError } from '#lib/server/errors.ts';
import { assertResourceAccess, type ServiceActor } from '#lib/server/services/access-control.ts';
import { bodiesEqual } from '#lib/server/services/body-equality.ts';
import { persistContent, recordContentUpdate } from '#lib/server/services/documents.ts';

/** The document has a Yjs state: its body may only change through the collaboration server. */
export class CollaborativeBodyError extends DomainError {
	constructor(documentId: string) {
		super(`Document ${documentId} is collaborative; its body cannot be written directly`);
	}
}

/**
 * Writes `content`/`text` of a document that is not collaborative, with revision
 * and backlinks when the body changed. Returns `null` for a missing or trashed
 * document; throws {@link CollaborativeBodyError} for a collaborative one.
 */
export async function saveDocumentContent(
	db: Db,
	actor: ServiceActor,
	id: string,
	content: object,
	text: string
) {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});

	return db.transaction(async (tx) => {
		const [current] = await tx
			.select({ id: documents.id, content: documents.content })
			.from(documents)
			.where(
				and(
					eq(documents.id, id),
					eq(documents.teamId, actor.teamId),
					isNull(documents.deletedAt)
				)
			)
			.for('no key update');
		if (!current) return null;

		const [collab] = await tx
			.select({ documentId: yjsDocuments.documentId })
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, id))
			.limit(1);
		if (collab) throw new CollaborativeBodyError(id);

		// N-3: a save that changes nothing moves no counter and fans out to nobody.
		const contentChanged = !bodiesEqual(current.content, content);
		if (contentChanged) await persistContent(tx, id, content, text);
		const updated = contentChanged
			? await recordContentUpdate(tx, actor, id, content)
			: { id, updatedAt: null, revision: null };
		if (!updated) return null;
		return { ...updated, contentChanged };
	});
}
