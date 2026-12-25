/**
 * Editor-side capture for the collaborative-history log (Option C, Phase 1).
 * Called from the Hocuspocus store hook (debounced) to record what the editor
 * changed since the last LOGGED state. Own module (design §12a) — keeps the
 * capture out of the documents.ts monolith and the hocuspocus.ts hot path lean.
 *
 * No double-counting with the Body-Command Port: BOTH writers diff against the
 * DB log (`getLoggedStateVector`), so a change the Port already logged is absent
 * from the store-hook delta (the state vectors match → skip). No shared in-memory
 * cursor needed; self-correcting.
 *
 * One delta per save window. Its author is the last person who typed in the
 * window; everyone who typed in it is recorded next to the entry
 * (`document_update_authors`). The delta itself is not split per author.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { Doc as YDoc } from 'yjs';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import {
	getLoggedStateVector,
	maybeCreateSnapshot,
} from '#lib/server/services/document-history.ts';
import { appendDocumentUpdate } from '#lib/server/services/document-update-log.ts';

/**
 * Records the editor's delta since the last logged state. `authors` are the
 * users who edited in this save window, oldest first; the last one is credited
 * as the author. No-op when nothing new has been logged-vs-current (e.g. the
 * store fired only because the Port already persisted the change).
 */
export async function captureEditorUpdate(
	db: DbOrTx,
	documentId: string,
	doc: YDoc,
	authors: readonly string[]
): Promise<void> {
	// Active documents only — don't log edits to a trashed doc (soft-delete gate).
	const [row] = await db
		.select({ teamId: documents.teamId })
		.from(documents)
		.where(and(eq(documents.id, documentId), isNull(documents.deletedAt)))
		.limit(1);
	if (!row) return; // document gone or trashed — nothing to attribute history to
	const teamId = row.teamId;
	const authorUserId = authors.at(-1) ?? null;

	const Y = await import('yjs');
	const loggedSV = await getLoggedStateVector(db, documentId, teamId);
	const currentSV = Buffer.from(Y.encodeStateVector(doc));
	// Already-logged (Port or a prior store) — nothing new to record.
	if (loggedSV && currentSV.equals(loggedSV)) return;

	const delta = Buffer.from(
		loggedSV ? Y.encodeStateAsUpdate(doc, loggedSV) : Y.encodeStateAsUpdate(doc)
	);
	const res = await appendDocumentUpdate(db, {
		documentId,
		teamId,
		update: delta,
		authorUserId,
		origin: 'editor',
		// The editor only connects with a browser session (`onAuthenticate`).
		actor: { kind: 'session', ref: null },
		coAuthorUserIds: authors,
	});
	if (!res.ok) {
		// Error-level (M-4 visibility / T-C-4): a dropped capture means the history
		// log silently falls behind the live document — surface it for alerting
		// instead of a quiet warn. `invalid` is an internal bug; `too_large` means
		// the document exceeds the collaborative size limit (its persistence is
		// blocked too) and its history stops until it shrinks.
		if (res.reason === 'invalid') {
			logger.error('Editor history update failed validation, dropped from history log', {
				documentId,
				authorUserId,
			});
		} else {
			logger.error(
				'Editor history update exceeds the size limit — change NOT recorded in history (document over the collaborative size limit)',
				{ documentId, limitBytes: res.limit }
			);
		}
		return;
	}

	// Bound the replay window: snapshot once enough deltas have accrued.
	await maybeCreateSnapshot(db, documentId, teamId);
}
