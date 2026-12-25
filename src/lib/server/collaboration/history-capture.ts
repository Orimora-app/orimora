/**
 * The editor's entries in the collaborative-history log (Option C; design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, S0-6). Used by the store
 * hook (`collab-store.ts`) under the document's save mutex:
 *
 *   1. {@link readHistoryLog} (asynchronous): what the log already holds.
 *   2. {@link planEditorHistory} (synchronous): the difference between the
 *      live document and the log, taken in the same tick as the snapshot that
 *      is stored, so the entry never holds more than the stored body.
 *   3. {@link writeHistoryEntry}: the entry, in a savepoint of the commit.
 *
 * The text comes first. None of the three may keep what was typed from being
 * stored: each hands a failure back instead of throwing, and the store reports
 * it once the body is committed ({@link reportLostHistoryEntry}). What an entry
 * missed is logged by the next store, or by the next load
 * (`collab-load.ts`), whichever comes first.
 *
 * No double-counting with the Body-Command Port: both writers diff against the
 * log, so a change the port already logged is absent from the editor's delta.
 *
 * One entry per save window. Its author is the last person who typed in the
 * window; everyone who typed in it is recorded next to the entry
 * (`document_update_authors`). The delta itself is not split per author.
 */
import type { Doc as YDoc } from 'yjs';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { logger } from '#lib/server/logger.ts';
import { getLoggedCoverage, type LoggedCoverage } from '#lib/server/services/document-history.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { isTransientDbError } from '#lib/server/collaboration/body-commit.ts';
import { dbErrorCode, redactDbError } from '#lib/server/collaboration/db-error.ts';
import { appendDocumentUpdate } from '#lib/server/services/document-update-log.ts';

/** The Yjs functions the delta needs, loaded ahead so the delta itself is synchronous. */
export type HistoryDeltaModule = Pick<
	typeof import('yjs'),
	| 'encodeStateAsUpdate'
	| 'snapshot'
	| 'decodeSnapshot'
	| 'equalSnapshots'
	| 'emptySnapshot'
	| 'snapshotContainsUpdate'
>;

/**
 * What `doc` holds that the log does not, as a Yjs update; `null` when there is
 * nothing new. Compared by Yjs snapshot (state vector and delete set), not by
 * state vector alone: deleting text moves no clock, and a change that only
 * deletes would otherwise never be recorded.
 *
 * "Nothing new" also covers a log that holds more than `doc` (a stored state
 * that fell behind its log): the update would add nothing to the log, and
 * appending it on every call would never make the two equal.
 *
 * Synchronous on purpose: call it in the same tick as `snapshotYDoc`.
 */
export function editorHistoryDelta(
	Y: HistoryDeltaModule,
	doc: YDoc,
	logged: LoggedCoverage | null
): Buffer | null {
	const known = logged ? Y.decodeSnapshot(logged.snapshot) : Y.emptySnapshot;
	if (Y.equalSnapshots(Y.snapshot(doc), known)) return null;
	const delta = logged
		? Y.encodeStateAsUpdate(doc, logged.stateVector)
		: Y.encodeStateAsUpdate(doc);
	if (logged && Y.snapshotContainsUpdate(known, delta)) return null;
	return Buffer.from(delta);
}

export interface EditorHistoryEntry {
	documentId: string;
	teamId: string;
	delta: Buffer;
	/** Who edited in this save window, oldest first; the last one is the author. */
	authors: readonly string[];
}

/**
 * Appends the editor's entry. Returns whether it was recorded: an entry over
 * the size limit or one that does not decode is reported and left out, the
 * body it belongs to is stored regardless. Database errors propagate; the
 * caller decides what a failed history write may cost.
 */
export async function recordEditorHistory(db: DbOrTx, entry: EditorHistoryEntry): Promise<boolean> {
	const authorUserId = entry.authors.at(-1) ?? null;
	const res = await appendDocumentUpdate(db, {
		documentId: entry.documentId,
		teamId: entry.teamId,
		update: entry.delta,
		authorUserId,
		origin: 'editor',
		// The editor only connects with a browser session (`onAuthenticate`).
		actor: { kind: 'session', ref: null },
		coAuthorUserIds: entry.authors,
	});
	if (res.ok) return true;
	// Error-level (M-4 visibility / T-C-4): the history log falls behind the
	// live document. `invalid` is an internal bug; `too_large` means the document
	// exceeds the collaborative size limit and its history stops until it shrinks.
	if (res.reason === 'invalid') {
		logger.error('Editor history update failed validation, dropped from history log', {
			documentId: entry.documentId,
			authorUserId,
		});
	} else {
		logger.error(
			'Editor history update exceeds the size limit: change NOT recorded in history',
			{ documentId: entry.documentId, limitBytes: res.limit }
		);
	}
	return false;
}

/** What the history log holds for a document, or why that could not be read. */
export type LogReading =
	{ known: true; coverage: LoggedCoverage | null } | { known: false; failure: Error };

/**
 * Reads what the history log holds. A failure that passes on its own
 * propagates: nothing is stored yet, the store is simply retried. Any other is
 * handed back, and the store writes the body without an entry. "Unknown" is
 * not "empty": an empty log would make the entry hold the whole document a
 * second time.
 */
export async function readHistoryLog(
	db: DbOrTx,
	documentId: string,
	teamId: string
): Promise<LogReading> {
	try {
		return { known: true, coverage: await getLoggedCoverage(db, documentId, teamId) };
	} catch (err) {
		const failure = redactDbError('Reading the history log', err);
		if (isTransientDbError(failure)) throw failure;
		return { known: false, failure };
	}
}

/** The entry a store should write: its delta, or why there can be none. */
export interface HistoryPlan {
	/** What the log lacks; `null` when nothing, or when it could not be told. */
	delta: Buffer | null;
	/** Set when the delta could not be built: this store writes no entry. */
	failure?: Error;
}

/**
 * {@link editorHistoryDelta} for the store hook: never throws. A log that
 * could not be read, or a delta that cannot be built (a logged snapshot that
 * does not decode), yields no entry and the failure, not a failed store.
 */
export function planEditorHistory(Y: HistoryDeltaModule, doc: YDoc, log: LogReading): HistoryPlan {
	if (!log.known) return { delta: null, failure: log.failure };
	try {
		return { delta: editorHistoryDelta(Y, doc, log.coverage) };
	} catch (err) {
		// A Yjs error, not a database error: it carries no document text.
		const failure = err instanceof Error ? err : new Error('History delta failed');
		return { delta: null, failure };
	}
}

export type HistoryWrite = { recorded: boolean; failure?: Error };

/**
 * Writes the entry in a savepoint of the caller's transaction. Any failure
 * rolls back the savepoint only and is handed back: the body the transaction
 * also holds is committed regardless.
 */
export async function writeHistoryEntry(
	tx: DbOrTx,
	entry: EditorHistoryEntry
): Promise<HistoryWrite> {
	try {
		return {
			recorded: await tx.transaction((savepoint) => recordEditorHistory(savepoint, entry)),
		};
	} catch (err) {
		return { recorded: false, failure: redactDbError('Editor history entry', err) };
	}
}

/** Documents whose lost entry is already reported: one report per incident, not per store. */
const reportedLost = new Set<string>();

/**
 * The body is committed, its history entry is not. While another store is
 * scheduled for the entry (`retried`), that is only logged. Otherwise it is
 * reported as fatal, once per document until an entry is written again
 * ({@link forgetLostHistoryEntry}).
 */
export function reportLostHistoryEntry(
	documentId: string,
	failure: Error,
	opts: { retried: boolean }
): void {
	const context = { documentId, errorCode: dbErrorCode(failure) };
	if (opts.retried) {
		logger.warn('Editor change stored; its history entry is retried', context);
		return;
	}
	if (reportedLost.has(documentId)) return;
	reportedLost.add(documentId);
	logger.error('Editor change stored, but its history entry could not be written', context);
	getErrorTracker().captureException(failure, {
		level: 'fatal',
		transaction: 'collab.editorHistory',
		tags: { subsystem: 'collab' },
	});
}

/** An entry was written, or the document was unloaded: a later loss is a new incident. */
export function forgetLostHistoryEntry(documentId: string): void {
	reportedLost.delete(documentId);
}
