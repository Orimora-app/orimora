/**
 * The editor's entries in the collaborative-history log (Option C; design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, S0-6). Three steps, used by
 * the store hook (`collab-store.ts`) under the document's save mutex:
 *
 *   1. {@link getLoggedCoverage} (asynchronous): what the log already holds.
 *   2. {@link editorHistoryDelta} (synchronous): the difference between the
 *      live document and the log, taken in the same tick as the snapshot that
 *      is stored, so the entry never holds more than the stored body.
 *   3. {@link recordEditorHistory}: the entry, in the transaction of the commit.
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
import type { LoggedCoverage } from '#lib/server/services/document-history.ts';
import { appendDocumentUpdate } from '#lib/server/services/document-update-log.ts';

/** The Yjs functions the delta needs, loaded ahead so the delta itself is synchronous. */
export type HistoryDeltaModule = Pick<
	typeof import('yjs'),
	'encodeStateAsUpdate' | 'snapshot' | 'decodeSnapshot' | 'equalSnapshots' | 'emptySnapshot'
>;

/**
 * What `doc` holds that the log does not, as a Yjs update; `null` when there is
 * nothing new. Compared by Yjs snapshot (state vector and delete set), not by
 * state vector alone: deleting text moves no clock, and a change that only
 * deletes would otherwise never be recorded.
 *
 * Synchronous on purpose: call it in the same tick as `snapshotYDoc`.
 */
export function editorHistoryDelta(
	Y: HistoryDeltaModule,
	doc: YDoc,
	logged: LoggedCoverage | null
): Buffer | null {
	const current = Y.snapshot(doc);
	const known = logged ? Y.decodeSnapshot(logged.snapshot) : Y.emptySnapshot;
	if (Y.equalSnapshots(current, known)) return null;
	return Buffer.from(
		logged ? Y.encodeStateAsUpdate(doc, logged.stateVector) : Y.encodeStateAsUpdate(doc)
	);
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
