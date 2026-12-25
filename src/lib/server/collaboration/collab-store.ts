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
	forgetLostHistoryEntry,
	planEditorHistory,
	readHistoryLog,
	reportLostHistoryEntry,
	writeHistoryEntry,
	type HistoryPlan,
	type LogReading,
} from '#lib/server/collaboration/history-capture.ts';
import { maybeCreateSnapshot } from '#lib/server/services/document-history.ts';
import { publishBodyChanged } from '#lib/server/collaboration/body-effects.ts';
import {
	collabAuthorHooks,
	oweHistoryAuthors,
	restoreAuthors,
	takeAuthors,
	takeOwedHistoryAuthors,
} from '#lib/server/collaboration/collab-authors.ts';
import { dbErrorCode, redactDbError } from '#lib/server/collaboration/db-error.ts';
import { COLLAB_AWARD_MESSAGE, COLLAB_STORED_MESSAGE } from '#lib/shared/collab-messages.ts';

/** What the store needs from a live Hocuspocus document; a plain Y.Doc in tests. */
type StoredDocument = YDoc & {
	getConnections?: () => Array<{ context: unknown; sendStateless(payload: string): void }>;
};

export interface CollabStorePayload {
	/**
	 * Set by a caller that stores again itself (the port's settle loop): a
	 * momentary history failure is then its to retry, not a lost entry.
	 */
	callerRetries?: boolean;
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
 *
 * When the body is not stored, the window's authors are kept for the next
 * store. When only its history entry is missing, the entry stays owed to them.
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
	// Authors of an earlier window whose body is stored and whose entry is not.
	const owed = takeOwedHistoryAuthors(documentId);
	let snapshot: BodySnapshot;
	let history: HistoryPlan;
	let committed: EditorCommitOutcome;
	try {
		snapshot = snapshotYDoc(document, modules);
		history = planEditorHistory(Y, document, log);
		// An account deleted while its edit sat in the window would fail the
		// commit's and the entry's foreign keys.
		const existing = await existingAuthors(db, [
			...(owed ?? []).filter((id) => !authors.includes(id)),
			...authors,
		]);
		committed = await commitWithHistory(db, {
			documentId,
			teamId: row.teamId,
			snapshot,
			authors: existing.filter((id) => authors.includes(id)),
			historyAuthors: existing,
			historyDelta: history.delta,
		});
	} catch (err) {
		restoreAuthors(documentId, authors);
		if (owed) oweHistoryAuthors(documentId, owed);
		if (isTransientDbError(err) && scheduleRetry(payload)) return null;
		// Given up or not transient: the next failure starts a fresh count.
		retries.delete(documentId);
		throw err;
	}
	const { result } = committed;
	// Only from here on is "stored" true: the transaction is committed.
	const entryExpected = result.changed || authors.length > 0 || owed !== null;
	const lostEntry =
		result.status === 'committed'
			? (committed.historyFailure ?? (entryExpected ? history.failure : undefined))
			: undefined;
	if (lostEntry) {
		oweHistoryEntry(payload, [...(owed ?? []), ...authors], lostEntry);
	} else {
		// Not fully committed: whatever entry was owed before still is.
		if (owed && result.status !== 'committed') oweHistoryAuthors(documentId, owed);
		retries.delete(documentId);
		if (committed.historyRecorded) forgetLostHistoryEntry(documentId);
	}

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
	await publishEditorChange(db, {
		documentId,
		teamId: row.teamId,
		result,
		authors: committed.authors,
		document,
	});
	return result;
}

/**
 * The body is stored, its history entry is not. The entry stays owed to its
 * authors (`collab-authors.ts`): the next store writes it and names them, and
 * a body command that comes first waits for it (`settleEditorChanges`) and
 * does not log their text under its own actor. They are not put back among
 * the window's authors: they were credited for this change already.
 *
 * A failure that passes on its own gets another store right away, counted like
 * any retry; one that does not, or whose retries are used up, is left to the
 * next edit or the next load, which both log what the log lacks.
 *
 * Intended consequence: while the entry keeps failing, body commands on this
 * document fail too. The port is strict about history anyway: it fails when
 * it cannot write its own entry.
 */
function oweHistoryEntry(payload: CollabStorePayload, authors: string[], failure: Error): void {
	const documentId = payload.documentName;
	oweHistoryAuthors(documentId, authors);
	const retried =
		isTransientDbError(failure) && (payload.callerRetries === true || scheduleRetry(payload));
	if (!retried) retries.delete(documentId);
	reportLostHistoryEntry(documentId, failure, { retried });
}

interface EditorCommit {
	documentId: string;
	teamId: string;
	snapshot: BodySnapshot;
	/** Who edited in this window and still has an account, oldest first. */
	authors: string[];
	/** Whom the history entry names: `authors`, and those an earlier entry is owed to. */
	historyAuthors: string[];
	/** What the log lacks, from the same tick as `snapshot`; `null` when nothing. */
	historyDelta: Buffer | null;
}

interface EditorCommitOutcome {
	result: BodyCommitResult;
	authors: string[];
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
	const { documentId, teamId, snapshot, authors, historyAuthors, historyDelta } = commit;
	try {
		return await db.transaction(async (tx) => {
			const result = await commitBody(tx, {
				documentId,
				teamId,
				snapshot,
				authorUserId: authors.at(-1) ?? null,
				sessionAuthorUserIds: authors,
			});
			if (result.status !== 'committed' || !historyDelta) {
				return { result, authors, historyRecorded: false };
			}
			const written = await writeHistoryEntry(tx, {
				documentId,
				teamId,
				delta: historyDelta,
				authors: historyAuthors,
			});
			return {
				result,
				authors,
				historyRecorded: written.recorded,
				historyFailure: written.failure,
			};
		});
	} catch (err) {
		// Redacted: the queries carry the body and the Yjs update (review 3, D).
		const failure = redactDbError('Collab store commit', err);
		if (isTransientDbError(failure)) throw failure;
		// The transaction as a whole failed for good (at its COMMIT, or ended by
		// the server). Inside it, the commit's own safety net was only a
		// savepoint and went with it. Store the body again on its own, where
		// `commitBody` can still fall back to the state alone; the entry is owed.
		const result = await commitBody(db, {
			documentId,
			teamId,
			snapshot,
			authorUserId: authors.at(-1) ?? null,
			sessionAuthorUserIds: authors,
		});
		return { result, authors, historyRecorded: false, historyFailure: failure };
	}
}

/**
 * Those of `authors` who still have an account, in order. If that cannot be
 * told for good, all of them: the commit then decides. A failure that passes
 * on its own propagates, and the store is retried.
 */
async function existingAuthors(db: DbOrTx, authors: string[]): Promise<string[]> {
	if (authors.length === 0) return authors;
	try {
		const rows = await db
			.select({ id: users.id })
			.from(users)
			.where(inArray(users.id, authors));
		const known = new Set(rows.map((user) => user.id));
		return authors.filter((id) => known.has(id));
	} catch (err) {
		const failure = redactDbError('Looking up the authors of a save window', err);
		if (isTransientDbError(failure)) throw failure;
		logger.error('Authors of a save window could not be checked', {
			errorCode: dbErrorCode(failure),
		});
		return authors;
	}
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
	forgetLostHistoryEntry(data.documentName);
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
