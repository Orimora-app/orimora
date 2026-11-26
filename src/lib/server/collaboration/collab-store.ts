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
import { publishBodyChanged } from './body-effects';
import { restoreAuthors, takeAuthors } from './collab-authors';
import { COLLAB_AWARD_MESSAGE } from '#lib/shared/collab-messages.ts';

/** What the store needs from a live Hocuspocus document; a plain Y.Doc in tests. */
type StoredDocument = YDoc & {
	getConnections?: () => Array<{ context: unknown; sendStateless(payload: string): void }>;
};

export interface CollabStorePayload {
	documentName: string;
	document: StoredDocument;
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
 * the history delta (best effort, as before), then the side effects of a
 * change. Throws when the commit fails, so Hocuspocus keeps the document in
 * memory and stores again later; the authors of the window are kept for it.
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

	// The window's authors and the snapshot belong together: take both now.
	const authors = takeAuthors(documentId);
	let result: BodyCommitResult;
	try {
		result = await commitBody(db, {
			documentId,
			teamId: row.teamId,
			snapshot: snapshotYDoc(document, modules),
			authorUserId: authors.at(-1) ?? null,
		});
	} catch (err) {
		restoreAuthors(documentId, authors);
		throw err;
	}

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

	await publishEditorChange(db, { documentId, teamId: row.teamId, result, authors, document });
	return result;
}

async function publishEditorChange(
	db: DbOrTx,
	change: {
		documentId: string;
		teamId: string;
		result: BodyCommitResult;
		authors: string[];
		document: StoredDocument;
	}
): Promise<void> {
	try {
		const awards = await publishBodyChanged(db, {
			documentId: change.documentId,
			teamId: change.teamId,
			result: change.result,
			authorUserIds: change.authors,
			origin: 'editor',
		});
		if (awards.size === 0) return;
		// No HTTP response carries the award any more: tell each author's editor.
		for (const connection of change.document.getConnections?.() ?? []) {
			const meta = awards.get(userIdFrom(connection.context) ?? '');
			if (meta)
				connection.sendStateless(JSON.stringify({ type: COLLAB_AWARD_MESSAGE, meta }));
		}
	} catch (err) {
		logger.error('Side effects of a collaborative change failed', {
			documentId: change.documentId,
			error: err,
		});
	}
}
