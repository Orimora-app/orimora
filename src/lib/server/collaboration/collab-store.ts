/**
 * The Hocuspocus store hook (design v3, §4.4). Runs under the document's
 * `saveMutex` (Hocuspocus holds it around `onStoreDocument`), so it may call
 * {@link commitBody} directly.
 *
 * The state is taken from the live document, not from `payload.state`: that
 * buffer was encoded in an earlier tick than a projection derived here would
 * be, and the two must come from the same moment.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { Doc as YDoc } from 'yjs';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import {
	commitBody,
	loadSnapshotModules,
	snapshotYDoc,
	type BodyCommitResult,
} from './body-commit';
import { captureEditorUpdate } from './history-capture';

export interface CollabStorePayload {
	documentName: string;
	document: YDoc;
	/** Context of the connection that sent the last update (Hocuspocus `lastContext`). */
	lastContext?: unknown;
}

/** User ID from a connection context, if the update came from a signed-in user. */
function userIdFrom(context: unknown): string | null {
	const id = (context as { user?: { id?: unknown } } | undefined)?.user?.id;
	return typeof id === 'string' ? id : null;
}

/**
 * Persists the live document: state and projection through the single writer,
 * then the history delta (best effort, as before). Throws when the commit
 * fails, so Hocuspocus keeps the document in memory and stores again later.
 */
export async function storeCollabDocument(
	db: DbOrTx,
	payload: CollabStorePayload
): Promise<BodyCommitResult | null> {
	const { documentName: documentId, document, lastContext } = payload;
	const modules = await loadSnapshotModules();
	const [row] = await db
		.select({ teamId: documents.teamId })
		.from(documents)
		.where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
		.limit(1);
	if (!row) {
		logger.warn('Collab store skipped: document missing or in the trash', { documentId });
		return null;
	}

	const result = await commitBody(db, {
		documentId,
		teamId: row.teamId,
		snapshot: snapshotYDoc(document, modules),
		authorUserId: userIdFrom(lastContext),
	});

	if (result.status === 'too_large') {
		logger.warn('Yjs state exceeds size limit, dropping update', { documentId });
		return result;
	}
	if (result.status === 'gone') {
		// Trashed between the lookup above and the row lock in commitBody.
		logger.warn('Collab store skipped: document is in the trash', { documentId });
		return result;
	}

	// Collaborative history: the editor's delta since the last logged state,
	// attributed to the storing user. Best effort: the body is already stored.
	try {
		await captureEditorUpdate(
			db,
			documentId,
			document,
			lastContext as Parameters<typeof captureEditorUpdate>[3]
		);
	} catch (err) {
		logger.error('Failed to capture editor update into history log', {
			documentId,
			error: err,
		});
	}
	return result;
}
