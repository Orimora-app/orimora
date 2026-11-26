/**
 * Tells a connecting editor the generation of the document's Yjs state (design
 * v3, §6.3), so its local buffer only ever merges into the state it came from.
 *
 * The row is created here when the document was opened empty: loading leaves
 * no row for an empty body, and the editor must know the generation before it
 * opens its buffer, not only after the first store.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents, yjsDocuments } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import { COLLAB_GENERATION_MESSAGE } from '#lib/shared/collab-messages.ts';

/** Encoded state of an empty Y.Doc: what Hocuspocus loaded for an empty body. */
const EMPTY_YJS_STATE = Buffer.from([0, 0]);

/**
 * The generation of `documentId`'s state; creates an empty state row if none
 * exists. `null` for a document that is missing or in the trash.
 */
export async function getOrCreateGeneration(
	db: DbOrTx,
	documentId: string
): Promise<string | null> {
	const [live] = await db
		.select({ id: documents.id })
		.from(documents)
		.where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
		.limit(1);
	if (!live) return null;
	await db
		.insert(yjsDocuments)
		.values({ documentId, state: EMPTY_YJS_STATE })
		.onConflictDoNothing({ target: yjsDocuments.documentId });
	const [row] = await db
		.select({ generation: yjsDocuments.generation })
		.from(yjsDocuments)
		.where(eq(yjsDocuments.documentId, documentId))
		.limit(1);
	if (!row) throw new Error(`No Yjs state row for document ${documentId}`);
	return row.generation;
}

/** Hocuspocus `connected` step: send the generation to the new connection. */
export async function announceGeneration(
	db: DbOrTx,
	data: { documentName: string; connection: { sendStateless(payload: string): void } }
): Promise<void> {
	try {
		const generation = await getOrCreateGeneration(db, data.documentName);
		if (!generation) return;
		data.connection.sendStateless(
			JSON.stringify({ type: COLLAB_GENERATION_MESSAGE, generation })
		);
	} catch (err) {
		// Without a generation the editor runs without a local buffer; it still edits.
		logger.error('Could not announce the Yjs generation', {
			documentId: data.documentName,
			error: err,
		});
	}
}
