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
	isTransientDbError,
	loadSnapshotModules,
	snapshotYDoc,
	type BodyCommitResult,
	type BodySnapshot,
} from '#lib/server/collaboration/body-commit.ts';
import { captureEditorUpdate } from '#lib/server/collaboration/history-capture.ts';
import { publishBodyChanged } from '#lib/server/collaboration/body-effects.ts';
import {
	collabAuthorHooks,
	restoreAuthors,
	takeAuthors,
} from '#lib/server/collaboration/collab-authors.ts';
import { redactDbError } from '#lib/server/collaboration/db-error.ts';
import { COLLAB_AWARD_MESSAGE, COLLAB_STORED_MESSAGE } from '#lib/shared/collab-messages.ts';

/** What the store needs from a live Hocuspocus document; a plain Y.Doc in tests. */
type StoredDocument = YDoc & {
	getConnections?: () => Array<{ context: unknown; sendStateless(payload: string): void }>;
};

export interface CollabStorePayload {
	documentName: string;
	document: StoredDocument;
	/** The Hocuspocus instance, to schedule another store after a transient failure. */
	instance?: { storeDocumentHooks(document: never, payload: never): unknown };
}

/** Attempts after a transient failure before giving up (one per store debounce, ~2 s). */
export const MAX_STORE_RETRIES = 30;

const retries = new Map<string, number>();

/** User ID from a connection context, if the update came from a signed-in user. */
function userIdFrom(context: unknown): string | null {
	const id = (context as { user?: { id?: unknown } } | undefined)?.user?.id;
	return typeof id === 'string' ? id : null;
}

/**
 * Persists the live document: state and projection through the single writer,
 * the history delta (best effort), then the side effects of a change.
 *
 * A transient database failure (lock timeout, deadlock) schedules another
 * store. Hocuspocus 4.9 does not: it only logs a failed store, and once nothing
 * is pending it unloads the document when the last editor leaves, dropping what
 * was not stored. A scheduled store counts as pending, which also keeps the
 * document loaded through a shutdown until it is stored. Other failures throw.
 * The window's authors are kept for the next attempt either way.
 */
export async function storeCollabDocument(
	db: DbOrTx,
	payload: CollabStorePayload
): Promise<BodyCommitResult | null> {
	const { documentName: documentId, document } = payload;
	const modules = await loadSnapshotModules();
	let row: { teamId: string } | undefined;
	try {
		[row] = await db
			.select({ teamId: documents.teamId })
			.from(documents)
			.where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
			.limit(1);
	} catch (err) {
		// The database can be gone here as well as in the commit (restart).
		if (isTransientDbError(err) && scheduleRetry(payload)) return null;
		throw err;
	}
	if (!row) {
		retries.delete(documentId);
		logger.warn('Collab store skipped: document missing or in the trash', { documentId });
		return null;
	}

	// The window's authors and the snapshot belong together: take both now.
	const authors = takeAuthors(documentId);
	const snapshot = snapshotYDoc(document, modules);
	let result: BodyCommitResult;
	try {
		result = await commitBody(db, {
			documentId,
			teamId: row.teamId,
			snapshot,
			authorUserId: authors.at(-1) ?? null,
		});
	} catch (err) {
		restoreAuthors(documentId, authors);
		if (isTransientDbError(err) && scheduleRetry(payload)) return null;
		// Given up or not transient: the next failure starts a fresh count.
		retries.delete(documentId);
		throw err;
	}
	retries.delete(documentId);

	if (result.status === 'too_large') {
		logger.warn('Yjs state exceeds size limit, dropping update', { documentId });
		return result;
	}
	if (result.status === 'committed' || result.status === 'state_only') {
		announceStored(document, snapshot);
	}
	if (result.status === 'state_only') {
		// The projection lags: credit this window when it catches up.
		restoreAuthors(documentId, authors);
		return result;
	}
	if (result.status === 'gone') {
		// Trashed between the lookup above and the row lock in commitBody.
		logger.warn('Collab store skipped: document is in the trash', { documentId });
		return result;
	}

	// Collaborative history: the editor's delta since the last logged state,
	// credited to the window's main author. Best effort: the body is stored.
	try {
		const mainAuthor = authors.at(-1);
		await captureEditorUpdate(
			db,
			documentId,
			document,
			mainAuthor ? { user: { id: mainAuthor } } : undefined
		);
	} catch (err) {
		// Redacted: the history insert's parameters are the Yjs update (review 3, D).
		logger.error('Failed to capture editor update into history log', {
			documentId,
			error: redactDbError('History capture', err),
		});
	}

	await publishEditorChange(db, { documentId, teamId: row.teamId, result, authors, document });
	return result;
}

/**
 * Tells every editor of `document` that `stored` is in the database, as a Yjs
 * snapshot. Their local buffers drop what it covers, and their save indicator
 * says "saved" only for what it covers.
 */
export function announceStored(document: StoredDocument, stored: BodySnapshot): void {
	const snapshot = stored.coverage.toString('base64');
	const message = JSON.stringify({ type: COLLAB_STORED_MESSAGE, snapshot });
	for (const connection of document.getConnections?.() ?? []) connection.sendStateless(message);
}

/**
 * Forgets `documentName`'s retry count, so a later load starts with every
 * attempt (review 3, finding K).
 */
export function forgetStoreRetries(documentName: string): void {
	retries.delete(documentName);
}

/** Hocuspocus `afterUnloadDocument`: the store's per-document state goes with the document. */
export async function forgetUnloadedDocument(data: { documentName: string }): Promise<void> {
	forgetStoreRetries(data.documentName);
	await collabAuthorHooks.afterUnloadDocument(data);
}

/** Schedules another store through Hocuspocus; `false` once the attempts are used up. */
function scheduleRetry(payload: CollabStorePayload): boolean {
	const documentId = payload.documentName;
	if (!payload.instance) {
		// Called directly (the port): its caller gets the error and may retry.
		logger.warn('Collab store hit a transient failure; leaving the retry to the caller', {
			documentId,
		});
		return false;
	}
	const attempt = (retries.get(documentId) ?? 0) + 1;
	if (attempt > MAX_STORE_RETRIES) {
		retries.delete(documentId);
		logger.error('Collab store keeps failing; giving up retrying', { documentId, attempt });
		return false;
	}
	retries.set(documentId, attempt);
	logger.warn('Collab store hit a transient failure; storing again', { documentId, attempt });
	payload.instance.storeDocumentHooks(payload.document as never, payload as never);
	return true;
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
