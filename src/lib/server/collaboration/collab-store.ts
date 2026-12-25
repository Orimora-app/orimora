/**
 * The Hocuspocus store hook (design v3, §4.4). Runs under the document's
 * `saveMutex` (Hocuspocus holds it around `onStoreDocument`), so it may call
 * {@link commitBody} directly.
 *
 * The state is taken from the live document, not from `payload.state`: that
 * buffer was encoded in an earlier tick than a projection derived here would
 * be, and the two must come from the same moment.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Doc as YDoc } from 'yjs';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents, users } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import {
	commitBody,
	isTransientDbError,
	loadSnapshotModules,
	snapshotYDoc,
	type BodyCommitResult,
	type BodySnapshot,
} from '#lib/server/collaboration/body-commit.ts';
import {
	editorHistoryDelta,
	recordEditorHistory,
	type EditorHistoryEntry,
} from '#lib/server/collaboration/history-capture.ts';
import {
	getLoggedCoverage,
	maybeCreateSnapshot,
	type LoggedCoverage,
} from '#lib/server/services/document-history.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { publishBodyChanged } from '#lib/server/collaboration/body-effects.ts';
import {
	collabAuthorHooks,
	restoreAuthors,
	takeAuthors,
} from '#lib/server/collaboration/collab-authors.ts';
import { dbErrorCode, redactDbError } from '#lib/server/collaboration/db-error.ts';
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
 * Persists the live document: state, projection and the history entry in one
 * transaction, then the side effects of a change.
 *
 * A transient database failure (lock timeout, deadlock) schedules another
 * store. Hocuspocus 4.9 does not: it only logs a failed store, and once nothing
 * is pending it unloads the document when the last editor leaves, dropping what
 * was not stored. A scheduled store counts as pending, which also keeps the
 * document loaded through a shutdown until it is stored. Other failures throw.
 * When the body is not stored, the window's authors are kept for the next
 * attempt. When only the history entry is lost, they are not: the next store
 * logs the content under its own authors.
 */
export async function storeCollabDocument(
	db: DbOrTx,
	payload: CollabStorePayload
): Promise<BodyCommitResult | null> {
	const { documentName: documentId, document } = payload;
	const modules = await loadSnapshotModules();
	const Y = await import('yjs');
	let row: { teamId: string } | undefined;
	let log: LogReading = { known: true, coverage: null };
	try {
		[row] = await db
			.select({ teamId: documents.teamId })
			.from(documents)
			.where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
			.limit(1);
		// What the history log holds, read before the snapshot. Nobody else
		// appends meanwhile: the port holds the same save mutex.
		if (row) log = await readHistoryLog(db, documentId, row.teamId);
	} catch (err) {
		// The database can be gone here as well as in the commit (restart).
		const failure = redactDbError('Reading before the collab store', err);
		if (isTransientDbError(failure) && scheduleRetry(payload)) return null;
		throw failure;
	}
	if (!row) {
		retries.delete(documentId);
		logger.warn('Collab store skipped: document missing or in the trash', { documentId });
		return null;
	}

	// The window's authors, the snapshot and the history delta belong together:
	// all three in this tick, no await in between. Taken later, the delta would
	// hold what was typed since, before it is stored and under these authors.
	const authors = takeAuthors(documentId);
	let snapshot: BodySnapshot;
	let committed: EditorCommitOutcome;
	try {
		snapshot = snapshotYDoc(document, modules);
		const historyDelta = log.known ? editorHistoryDelta(Y, document, log.coverage) : null;
		committed = await commitWithHistory(db, {
			documentId,
			teamId: row.teamId,
			snapshot,
			authors,
			historyDelta,
		});
	} catch (err) {
		restoreAuthors(documentId, authors);
		if (isTransientDbError(err) && scheduleRetry(payload)) return null;
		// Given up or not transient: the next failure starts a fresh count.
		retries.delete(documentId);
		throw err;
	}
	retries.delete(documentId);
	const { result } = committed;
	// Only now: the transaction is committed, so "stored" is true.
	if (committed.historyFailure) reportLostHistoryEntry(documentId, committed.historyFailure);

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

	if (committed.historyRecorded) await boundHistoryReplay(db, documentId, row.teamId);
	await publishEditorChange(db, { documentId, teamId: row.teamId, result, authors, document });
	return result;
}

/** What the history log holds for a document, or that it could not be read. */
type LogReading = { known: true; coverage: LoggedCoverage | null } | { known: false };

/**
 * Reads what the history log holds. The text comes first here too: a log that
 * cannot be read must not keep what was typed from being stored. A failure
 * that passes on its own propagates (the store is retried); any other is
 * reported as fatal, and this store writes the body without a history entry.
 * "Unknown" is not "empty": an empty log would make the entry hold the whole
 * document a second time.
 */
async function readHistoryLog(db: DbOrTx, documentId: string, teamId: string): Promise<LogReading> {
	try {
		return { known: true, coverage: await getLoggedCoverage(db, documentId, teamId) };
	} catch (err) {
		const failure = redactDbError('Reading the history log', err);
		if (isTransientDbError(failure)) throw failure;
		logger.error('History log could not be read; storing the change without an entry', {
			documentId,
			errorCode: dbErrorCode(failure),
		});
		getErrorTracker().captureException(failure, {
			level: 'fatal',
			transaction: 'collab.editorHistory',
			tags: { subsystem: 'collab' },
		});
		return { known: false };
	}
}

interface EditorCommit {
	documentId: string;
	teamId: string;
	snapshot: BodySnapshot;
	authors: string[];
	/** What the log lacks, from the same tick as `snapshot`; `null` when nothing. */
	historyDelta: Buffer | null;
}

interface EditorCommitOutcome {
	result: BodyCommitResult;
	historyRecorded: boolean;
	/** Set when the body was stored but its history entry could not be written. */
	historyFailure?: Error;
}

/**
 * The body and its history entry in one transaction: a crash between the two
 * cannot leave the log behind the stored body. The entry is written only with
 * a full commit; when the projection could not be written (`state_only`), the
 * next store logs the change, and the window's authors are kept for it.
 */
async function commitWithHistory(db: DbOrTx, commit: EditorCommit): Promise<EditorCommitOutcome> {
	const { documentId, teamId, snapshot, authors, historyDelta } = commit;
	try {
		return await db.transaction(async (tx) => {
			const result = await commitBody(tx, {
				documentId,
				teamId,
				snapshot,
				authorUserId: authors.at(-1) ?? null,
			});
			if (result.status !== 'committed' || !historyDelta) {
				return { result, historyRecorded: false };
			}
			const history = await recordHistoryInSavepoint(tx, {
				documentId,
				teamId,
				delta: historyDelta,
				authors,
			});
			return { result, ...history };
		});
	} catch (err) {
		// Redacted: the queries carry the body and the Yjs update (review 3, D).
		throw redactDbError('Collab store commit', err);
	}
}

type HistoryOutcome = { historyRecorded: boolean; historyFailure?: Error };

/**
 * Writes the history entry in a savepoint. The text comes first: an entry that
 * cannot be written must not cost what was typed. A failure that passes on its
 * own propagates, and the whole store is retried. Any other failure rolls back
 * the savepoint only and is handed back, to be reported once the body is
 * committed; the next store logs the change, credited to its own authors.
 *
 * One cause is expected and handled: an author whose account was deleted while
 * their edit sat in the save window. The entry is then written once more,
 * credited to the authors who still exist, so one missing account does not
 * cost the entry and everyone else's credit.
 */
async function recordHistoryInSavepoint(
	tx: DbOrTx,
	entry: EditorHistoryEntry
): Promise<HistoryOutcome> {
	const first = await tryHistoryEntry(tx, entry);
	if (!first.historyFailure) return first;
	const existing = await existingAuthors(tx, entry.authors);
	if (!existing || existing.length === entry.authors.length) return first;
	return tryHistoryEntry(tx, { ...entry, authors: existing });
}

async function tryHistoryEntry(tx: DbOrTx, entry: EditorHistoryEntry): Promise<HistoryOutcome> {
	try {
		const recorded = await tx.transaction((savepoint) => recordEditorHistory(savepoint, entry));
		return { historyRecorded: recorded };
	} catch (err) {
		const failure = redactDbError('Editor history entry', err);
		if (isTransientDbError(failure)) throw failure;
		return { historyRecorded: false, historyFailure: failure };
	}
}

/** Those of `authors` who still have an account, in order; `null` if that cannot be told. */
async function existingAuthors(tx: DbOrTx, authors: readonly string[]): Promise<string[] | null> {
	if (authors.length === 0) return null;
	try {
		const rows = await tx.transaction((savepoint) =>
			savepoint
				.select({ id: users.id })
				.from(users)
				.where(inArray(users.id, [...authors]))
		);
		const known = new Set(rows.map((user) => user.id));
		return authors.filter((id) => known.has(id));
	} catch (err) {
		const failure = redactDbError('Looking up the authors of a history entry', err);
		if (isTransientDbError(failure)) throw failure;
		return null;
	}
}

/** The body is committed, its history entry is not: say so where it is seen. */
function reportLostHistoryEntry(documentId: string, failure: Error): void {
	logger.error('Editor change stored, but its history entry could not be written', {
		documentId,
		errorCode: dbErrorCode(failure),
	});
	getErrorTracker().captureException(failure, {
		level: 'fatal',
		transaction: 'collab.editorHistory',
		tags: { subsystem: 'collab' },
	});
}

/** Bounds the replay window: snapshots the log once enough entries have accrued. Best effort. */
async function boundHistoryReplay(db: DbOrTx, documentId: string, teamId: string): Promise<void> {
	try {
		await maybeCreateSnapshot(db, documentId, teamId);
	} catch (err) {
		logger.error('Failed to snapshot the history log after an editor store', {
			documentId,
			error: redactDbError('History snapshot', err),
		});
	}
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
