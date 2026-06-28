/**
 * Collaborative document history (Option C, Phase 1) — the append-only Yjs-update
 * log. This module owns appending deltas (with author + origin), reconstructing a
 * past state by replaying the log, and listing the raw log. Snapshots/compaction
 * (Phase 2), burst-grouped blame (Phase 3) and restore (Phase 4) build on it.
 *
 * Deliberately its own module (design §12a) so the history feature does not grow
 * the `documents.ts` monolith. Design + threat model + phase-0 spike results:
 * `audit/2026-06-28-collaborative-history-design.md`.
 */
import { and, asc, desc, eq, lte } from 'drizzle-orm';
import { documentUpdates, type DocumentUpdateOrigin } from '$lib/server/db/schema';
import { firstRowOrThrow, type DbOrTx } from '$lib/server/db';
import { config } from '$lib/server/config';
import { checkYjsStateSize } from '$lib/server/collaboration/yjs-state-size-guard';

export interface AppendUpdateInput {
	documentId: string;
	teamId: string;
	/** The Yjs update (delta), or a merged author-burst (`Y.mergeUpdates`). */
	update: Buffer;
	/** Authenticated author; null only for system/import origins. Never client-supplied. */
	authorUserId: string | null;
	origin: DocumentUpdateOrigin;
}

export type AppendUpdateResult =
	| { ok: true; seq: number }
	| { ok: false; reason: 'too_large'; limit: number };

/**
 * Appends one update to the history log (size-guarded with the same ceiling as
 * the collab state). Returns the assigned `seq`, or `too_large` so the caller can
 * decide (the capture path skips; an explicit writer can surface an error).
 */
export async function appendDocumentUpdate(
	db: DbOrTx,
	input: AppendUpdateInput
): Promise<AppendUpdateResult> {
	const sizeCheck = checkYjsStateSize(input.update, config.collabMaxYjsStateBytes);
	if (!sizeCheck.ok) return { ok: false, reason: 'too_large', limit: sizeCheck.limit };

	const row = firstRowOrThrow(
		await db
			.insert(documentUpdates)
			.values({
				documentId: input.documentId,
				teamId: input.teamId,
				authorUserId: input.authorUserId,
				origin: input.origin,
				update: input.update,
			})
			.returning({ seq: documentUpdates.seq }),
		'appendDocumentUpdate'
	);
	return { ok: true, seq: row.seq };
}

/**
 * Reconstructs the ProseMirror-JSON body at a point in history by replaying the
 * logged updates (full replay for now; Phase 2 adds snapshot+window). `upToSeq`
 * = inclusive cut (omit for the latest reconstructed state). Returns `null` if
 * the document has no history yet. Team-scoped.
 */
export async function reconstructDocumentAt(
	db: DbOrTx,
	documentId: string,
	teamId: string,
	upToSeq?: number
): Promise<Record<string, unknown> | null> {
	const rows = await db
		.select({ update: documentUpdates.update })
		.from(documentUpdates)
		.where(
			and(
				eq(documentUpdates.documentId, documentId),
				eq(documentUpdates.teamId, teamId),
				upToSeq != null ? lte(documentUpdates.seq, upToSeq) : undefined
			)
		)
		.orderBy(asc(documentUpdates.seq));
	if (rows.length === 0) return null;

	const Y = await import('yjs');
	const { yDocToProsemirrorJSON } = await import('y-prosemirror');
	const doc = new Y.Doc();
	try {
		for (const r of rows) Y.applyUpdate(doc, r.update);
		return yDocToProsemirrorJSON(doc, 'prosemirror') as Record<string, unknown>;
	} finally {
		doc.destroy();
	}
}

/**
 * The Yjs **state vector** of everything currently in the history log for a
 * document (replays the log to a fresh doc). `null` if the log is empty. Writers
 * compute their history delta relative to THIS — not the live doc's loaded base —
 * so the log stays self-contained (the first entry is a full genesis state, every
 * later entry a delta on top). Team-scoped. O(log) for now; Phase 2 snapshots
 * bound it, and an in-memory cursor will cache it for the hot path.
 */
export async function getLoggedStateVector(
	db: DbOrTx,
	documentId: string,
	teamId: string
): Promise<Buffer | null> {
	const rows = await db
		.select({ update: documentUpdates.update })
		.from(documentUpdates)
		.where(and(eq(documentUpdates.documentId, documentId), eq(documentUpdates.teamId, teamId)))
		.orderBy(asc(documentUpdates.seq));
	if (rows.length === 0) return null;

	const Y = await import('yjs');
	const doc = new Y.Doc();
	try {
		for (const r of rows) Y.applyUpdate(doc, r.update);
		return Buffer.from(Y.encodeStateVector(doc));
	} finally {
		doc.destroy();
	}
}

export interface DocumentUpdateLogEntry {
	seq: number;
	authorUserId: string | null;
	origin: DocumentUpdateOrigin;
	createdAt: Date;
}

/**
 * Lists the raw history log for a document, newest first (metadata only — no
 * update bytes). Burst-grouping + diffs for the blame/timeline view come in
 * Phase 3. Team-scoped.
 */
export async function listDocumentUpdates(
	db: DbOrTx,
	documentId: string,
	teamId: string
): Promise<DocumentUpdateLogEntry[]> {
	return db
		.select({
			seq: documentUpdates.seq,
			authorUserId: documentUpdates.authorUserId,
			origin: documentUpdates.origin,
			createdAt: documentUpdates.createdAt,
		})
		.from(documentUpdates)
		.where(and(eq(documentUpdates.documentId, documentId), eq(documentUpdates.teamId, teamId)))
		.orderBy(desc(documentUpdates.seq));
}
