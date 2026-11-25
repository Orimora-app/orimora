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
import { and, asc, count, desc, eq, gt, lt, lte, notInArray } from 'drizzle-orm';
import {
	documentUpdates,
	documentSnapshots,
	documentCheckpoints,
	users,
	type DocumentUpdateOrigin,
} from '#lib/server/db/schema/index.ts';
import { firstRowOrThrow, type DbOrTx } from '#lib/server/db/index.ts';
import { logger } from '#lib/server/logger.ts';
import { config } from '#lib/server/config.ts';
import { checkYjsStateSize } from '#lib/server/collaboration/yjs-state-size-guard.ts';
import { assertDocumentReadableById, type ServiceActor } from './access-control';
import {
	diffTipTapJsonToLines,
	diffTipTapJsonToInlineParts,
	type RevisionDiffLine,
	type InlineDiffPart,
} from './revision-diff';
import { getTeamHistoryVersionsKept } from './teams';

/** Consecutive same-author/-origin updates within this gap form one timeline entry (design §5, Q3). */
export const TIMELINE_BURST_WINDOW_MS = 5 * 60 * 1000;

/**
 * Compaction keeps this many recent snapshot-intervals of FINE-GRAINED deltas;
 * older deltas are pruned (the history stays coarse — snapshot-/checkpoint-level —
 * below this). ~20 × SNAPSHOT_EVERY updates of fine-grained history retained.
 * (Per-team retention config is a follow-up; this is the default floor.)
 */
export const COMPACT_KEEP_INTERVALS = 20;

/**
 * Create a snapshot once this many updates have accumulated since the last one.
 * Bounds the replay window (reconstruction = nearest snapshot + ≤ this many
 * deltas) and the snapshot-build cost (amortized O(log)/N per write).
 */
export const SNAPSHOT_EVERY = 100;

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
	| { ok: false; reason: 'too_large'; limit: number }
	| { ok: false; reason: 'invalid' };

/**
 * Appends one update to the history log. Two boundary checks before persisting
 * (T-C-4 / T-C-8): size-guarded with the same ceiling as the collab state, and
 * validated as a decodable Yjs update so a malformed delta is rejected here rather
 * than breaking reconstruction later. Returns the assigned `seq`, or a failure
 * reason so the caller can decide (capture skips + surfaces; the Port fails the
 * write on `invalid`).
 */
export async function appendDocumentUpdate(
	db: DbOrTx,
	input: AppendUpdateInput
): Promise<AppendUpdateResult> {
	const sizeCheck = checkYjsStateSize(input.update, config.collabMaxYjsStateBytes);
	if (!sizeCheck.ok) return { ok: false, reason: 'too_large', limit: sizeCheck.limit };

	// Integrity check (T-C-8): reject bytes that are not a decodable Yjs update.
	const Y = await import('yjs');
	try {
		Y.decodeUpdate(input.update);
	} catch {
		return { ok: false, reason: 'invalid' };
	}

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
 * Internal: build a live Y.Doc from history = nearest snapshot with
 * `up_to_seq ≤ upToSeq` (or the latest snapshot when `upToSeq` is omitted), then
 * replay the trailing window of updates. Bounds work to one snapshot + ≤
 * SNAPSHOT_EVERY deltas instead of replay-from-zero. Caller MUST `doc.destroy()`.
 * `hasAny` is false when neither a snapshot nor any update exists up to the cut.
 */
async function loadReconstructedDoc(
	db: DbOrTx,
	documentId: string,
	teamId: string,
	upToSeq: number | undefined,
	Y: typeof import('yjs')
): Promise<{ doc: import('yjs').Doc; hasAny: boolean }> {
	const [snap] = await db
		.select({ upToSeq: documentSnapshots.upToSeq, state: documentSnapshots.state })
		.from(documentSnapshots)
		.where(
			and(
				eq(documentSnapshots.documentId, documentId),
				eq(documentSnapshots.teamId, teamId),
				upToSeq != null ? lte(documentSnapshots.upToSeq, upToSeq) : undefined
			)
		)
		.orderBy(desc(documentSnapshots.upToSeq))
		.limit(1);

	const doc = new Y.Doc();
	const fromSeq = snap?.upToSeq ?? 0;
	// Best-effort replay (T-C-8): a single corrupt/undecodable row must not throw
	// and take down ALL reconstruction/timeline/diff/restore for the document — skip
	// it and log. Yjs applies are idempotent + order-tolerant, so a skipped delta
	// degrades fidelity for that point only, not the whole history.
	if (snap) {
		try {
			Y.applyUpdate(doc, snap.state);
		} catch (err) {
			logger.error('Skipped corrupt history snapshot during reconstruction', {
				documentId,
				upToSeq: snap.upToSeq,
				error: err,
			});
		}
	}

	const rows = await db
		.select({ seq: documentUpdates.seq, update: documentUpdates.update })
		.from(documentUpdates)
		.where(
			and(
				eq(documentUpdates.documentId, documentId),
				eq(documentUpdates.teamId, teamId),
				gt(documentUpdates.seq, fromSeq),
				upToSeq != null ? lte(documentUpdates.seq, upToSeq) : undefined
			)
		)
		.orderBy(asc(documentUpdates.seq));
	for (const r of rows) {
		try {
			Y.applyUpdate(doc, r.update);
		} catch (err) {
			logger.error('Skipped corrupt history update during reconstruction', {
				documentId,
				seq: r.seq,
				error: err,
			});
		}
	}

	return { doc, hasAny: snap != null || rows.length > 0 };
}

/**
 * Reconstructs the ProseMirror-JSON body at a point in history (nearest snapshot
 * + replay window). `upToSeq` = inclusive cut (omit for the latest reconstructed
 * state). Returns `null` if the document has no history up to that point.
 * Team-scoped.
 */
export async function reconstructDocumentAt(
	db: DbOrTx,
	documentId: string,
	teamId: string,
	upToSeq?: number
): Promise<Record<string, unknown> | null> {
	const Y = await import('yjs');
	const { yDocToProsemirrorJSON } = await import('y-prosemirror');
	const { doc, hasAny } = await loadReconstructedDoc(db, documentId, teamId, upToSeq, Y);
	try {
		if (!hasAny) return null;
		return yDocToProsemirrorJSON(doc, 'prosemirror') as Record<string, unknown>;
	} finally {
		doc.destroy();
	}
}

/**
 * The Yjs **state vector** of everything currently in the history log for a
 * document. `null` if there is no history. Writers compute their history delta
 * relative to THIS — not the live doc's loaded base — so the log stays
 * self-contained (first entry = full genesis state, later entries = deltas on
 * top). Team-scoped; uses snapshot+window so it is not O(log).
 */
export async function getLoggedStateVector(
	db: DbOrTx,
	documentId: string,
	teamId: string
): Promise<Buffer | null> {
	const Y = await import('yjs');
	const { doc, hasAny } = await loadReconstructedDoc(db, documentId, teamId, undefined, Y);
	try {
		if (!hasAny) return null;
		return Buffer.from(Y.encodeStateVector(doc));
	} finally {
		doc.destroy();
	}
}

/** The highest update `seq` for a document, or 0 if the log is empty. */
export async function maxUpdateSeq(
	db: DbOrTx,
	documentId: string,
	teamId: string
): Promise<number> {
	const [row] = await db
		.select({ seq: documentUpdates.seq })
		.from(documentUpdates)
		.where(and(eq(documentUpdates.documentId, documentId), eq(documentUpdates.teamId, teamId)))
		.orderBy(desc(documentUpdates.seq))
		.limit(1);
	return row?.seq ?? 0;
}

/** The highest snapshotted `up_to_seq` for a document, or 0 if none. */
async function latestSnapshotSeq(db: DbOrTx, documentId: string, teamId: string): Promise<number> {
	const [row] = await db
		.select({ upToSeq: documentSnapshots.upToSeq })
		.from(documentSnapshots)
		.where(
			and(eq(documentSnapshots.documentId, documentId), eq(documentSnapshots.teamId, teamId))
		)
		.orderBy(desc(documentSnapshots.upToSeq))
		.limit(1);
	return row?.upToSeq ?? 0;
}

/**
 * Creates a snapshot at the current max `seq` (full state via snapshot+window).
 * No-op (returns null) when there are no new updates since the last snapshot.
 */
export async function createDocumentSnapshot(
	db: DbOrTx,
	documentId: string,
	teamId: string
): Promise<number | null> {
	const maxSeq = await maxUpdateSeq(db, documentId, teamId);
	const lastSnap = await latestSnapshotSeq(db, documentId, teamId);
	if (maxSeq <= lastSnap) return null; // nothing new to snapshot

	const Y = await import('yjs');
	const { doc, hasAny } = await loadReconstructedDoc(db, documentId, teamId, undefined, Y);
	try {
		if (!hasAny) return null;
		const state = Buffer.from(Y.encodeStateAsUpdate(doc));
		await db.insert(documentSnapshots).values({ documentId, teamId, upToSeq: maxSeq, state });
		return maxSeq;
	} finally {
		doc.destroy();
	}
}

/**
 * Creates a snapshot iff ≥ {@link SNAPSHOT_EVERY} updates have accumulated since
 * the last one. Called best-effort after capture; keeps the replay window bounded.
 */
export async function maybeCreateSnapshot(
	db: DbOrTx,
	documentId: string,
	teamId: string
): Promise<void> {
	const lastSnap = await latestSnapshotSeq(db, documentId, teamId);
	const rows = await db
		.select({ n: count() })
		.from(documentUpdates)
		.where(
			and(
				eq(documentUpdates.documentId, documentId),
				eq(documentUpdates.teamId, teamId),
				gt(documentUpdates.seq, lastSnap)
			)
		);
	if ((rows[0]?.n ?? 0) >= SNAPSHOT_EVERY) {
		await createDocumentSnapshot(db, documentId, teamId);
		// Bound storage to the team's configured retention: prune deltas AND old
		// snapshots now covered by newer ones (keeps the last N versions fine-
		// grained; checkpoints are protected). The team lookup runs only here —
		// at most once per SNAPSHOT_EVERY writes — so it is not on the hot path.
		const keepIntervals = await getTeamHistoryVersionsKept(db, teamId);
		await compactDocumentHistory(db, documentId, teamId, { keepIntervals });
	}
}

/**
 * Ensures a snapshot exists at exactly `atSeq` (so a point can be reconstructed
 * from the snapshot alone after the surrounding deltas are pruned). No-op if one
 * is already there or `atSeq` is 0. Used to protect checkpoints before compaction.
 */
export async function createSnapshotAtSeq(
	db: DbOrTx,
	documentId: string,
	teamId: string,
	atSeq: number
): Promise<void> {
	if (atSeq <= 0) return;
	const [existing] = await db
		.select({ id: documentSnapshots.id })
		.from(documentSnapshots)
		.where(
			and(
				eq(documentSnapshots.documentId, documentId),
				eq(documentSnapshots.teamId, teamId),
				eq(documentSnapshots.upToSeq, atSeq)
			)
		)
		.limit(1);
	if (existing) return;

	const Y = await import('yjs');
	const { doc, hasAny } = await loadReconstructedDoc(db, documentId, teamId, atSeq, Y);
	try {
		if (!hasAny) return;
		const state = Buffer.from(Y.encodeStateAsUpdate(doc));
		await db.insert(documentSnapshots).values({ documentId, teamId, upToSeq: atSeq, state });
	} finally {
		doc.destroy();
	}
}

/**
 * Prunes old history to the team's retention window, keeping the last
 * `keepIntervals` snapshot-intervals (= "versions"; default
 * {@link COMPACT_KEEP_INTERVALS}, team-configurable via `getHistoryVersionsKept`).
 * SAFE:
 *  1. ensures a snapshot at each checkpoint `at_seq` (so restore-to-checkpoint
 *     still works from the snapshot alone after pruning),
 *  2. only prunes deltas with `seq <= pruneBelow`, where `pruneBelow` is a
 *     snapshot's `up_to_seq` — so for any retained point T the nearest snapshot
 *     ≤ T is ≥ `pruneBelow`, i.e. its replay window contains only retained deltas,
 *  3. prunes snapshots strictly below `pruneBelow` too (their deltas are gone, so
 *     no RETAINED non-checkpoint point needs them) — EXCEPT snapshots that protect
 *     a checkpoint, which must survive for restore-to-checkpoint. This bounds the
 *     snapshot storage, which would otherwise grow without limit.
 * Trade-off (intended retention): fine-grained reconstruct/blame below `pruneBelow`
 * is lost; the floor snapshot + later snapshots + checkpoints remain restorable.
 */
export async function compactDocumentHistory(
	db: DbOrTx,
	documentId: string,
	teamId: string,
	opts?: { keepIntervals?: number }
): Promise<{ prunedUpdates: number; prunedSnapshots: number }> {
	const keepIntervals = opts?.keepIntervals ?? COMPACT_KEEP_INTERVALS;

	// 1. Protect checkpoints with a snapshot at their exact position.
	const checkpoints = await db
		.select({ atSeq: documentCheckpoints.atSeq })
		.from(documentCheckpoints)
		.where(
			and(
				eq(documentCheckpoints.documentId, documentId),
				eq(documentCheckpoints.teamId, teamId)
			)
		);
	for (const cp of checkpoints) await createSnapshotAtSeq(db, documentId, teamId, cp.atSeq);

	// 2. Pick the prune floor = up_to_seq of the snapshot `keepIntervals` back.
	const snaps = await db
		.select({ upToSeq: documentSnapshots.upToSeq })
		.from(documentSnapshots)
		.where(
			and(eq(documentSnapshots.documentId, documentId), eq(documentSnapshots.teamId, teamId))
		)
		.orderBy(asc(documentSnapshots.upToSeq));
	if (snaps.length <= keepIntervals) return { prunedUpdates: 0, prunedSnapshots: 0 };
	const pruneBelow = snaps[snaps.length - keepIntervals - 1]!.upToSeq;
	if (pruneBelow <= 0) return { prunedUpdates: 0, prunedSnapshots: 0 };

	// 3. Delete deltas at/under the floor (all covered by snapshots).
	const prunedDeltas = await db
		.delete(documentUpdates)
		.where(
			and(
				eq(documentUpdates.documentId, documentId),
				eq(documentUpdates.teamId, teamId),
				lte(documentUpdates.seq, pruneBelow)
			)
		)
		.returning({ seq: documentUpdates.seq });

	// 4. Delete snapshots strictly below the floor, except checkpoint-protecting
	//    ones (their deltas are gone, so they are the only way to restore that
	//    checkpoint). Keep the floor snapshot itself (it is the replay base).
	const protectedSeqs = checkpoints.map((c) => c.atSeq).filter((s) => s < pruneBelow);
	const prunedSnaps = await db
		.delete(documentSnapshots)
		.where(
			and(
				eq(documentSnapshots.documentId, documentId),
				eq(documentSnapshots.teamId, teamId),
				lt(documentSnapshots.upToSeq, pruneBelow),
				...(protectedSeqs.length > 0
					? [notInArray(documentSnapshots.upToSeq, protectedSeqs)]
					: [])
			)
		)
		.returning({ id: documentSnapshots.id });

	return { prunedUpdates: prunedDeltas.length, prunedSnapshots: prunedSnaps.length };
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

/** One author-burst in the blame/timeline view (design §5). */
export interface TimelineEntry {
	/** Update-seq range this burst spans (inclusive). */
	fromSeq: number;
	toSeq: number;
	authorUserId: string | null;
	authorName: string | null;
	origin: DocumentUpdateOrigin;
	startedAt: Date;
	endedAt: Date;
	/** Number of raw updates merged into this burst. */
	updateCount: number;
}

/**
 * The blame/timeline for a document (Option C, Phase 3): "who changed what when",
 * newest first. Consecutive updates by the same author + origin within
 * {@link TIMELINE_BURST_WINDOW_MS} are grouped into one entry. Metadata only — the
 * "what" (diff) is fetched per entry via {@link getTimelineDiff} so the list stays
 * cheap. Read-gated (Option C R7) + team-scoped.
 */
export async function getDocumentTimeline(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string
): Promise<TimelineEntry[]> {
	await assertDocumentReadableById(db, actor, documentId);

	const rows = await db
		.select({
			seq: documentUpdates.seq,
			authorUserId: documentUpdates.authorUserId,
			authorName: users.name,
			origin: documentUpdates.origin,
			createdAt: documentUpdates.createdAt,
		})
		.from(documentUpdates)
		.leftJoin(users, eq(users.id, documentUpdates.authorUserId))
		.where(
			and(
				eq(documentUpdates.documentId, documentId),
				eq(documentUpdates.teamId, actor.teamId)
			)
		)
		.orderBy(asc(documentUpdates.seq));

	const groups: TimelineEntry[] = [];
	for (const r of rows) {
		const last = groups[groups.length - 1];
		const sameBurst =
			last != null &&
			last.authorUserId === r.authorUserId &&
			last.origin === r.origin &&
			r.createdAt.getTime() - last.endedAt.getTime() <= TIMELINE_BURST_WINDOW_MS;
		if (sameBurst) {
			last.toSeq = r.seq;
			last.endedAt = r.createdAt;
			last.updateCount += 1;
		} else {
			groups.push({
				fromSeq: r.seq,
				toSeq: r.seq,
				authorUserId: r.authorUserId,
				authorName: r.authorName,
				origin: r.origin,
				startedAt: r.createdAt,
				endedAt: r.createdAt,
				updateCount: 1,
			});
		}
	}
	return groups.reverse(); // newest first for the UI
}

export type TimelineDiff =
	{ view: 'lines'; lines: RevisionDiffLine[] } | { view: 'inline'; parts: InlineDiffPart[] };

/**
 * The "what changed" for one timeline entry: the diff between the document state
 * BEFORE the burst (`fromSeq - 1`) and AT the burst's end (`toSeq`). Read-gated +
 * team-scoped. The rich diff component derives both its inline and split views
 * from `parts`, so this returns only the diff — no redundant Markdown bodies.
 */
export async function getTimelineDiff(
	db: DbOrTx,
	actor: ServiceActor,
	documentId: string,
	fromSeq: number,
	toSeq: number,
	view: 'lines' | 'inline' = 'lines'
): Promise<TimelineDiff> {
	await assertDocumentReadableById(db, actor, documentId);

	const before = await reconstructDocumentAt(db, documentId, actor.teamId, fromSeq - 1);
	const after = await reconstructDocumentAt(db, documentId, actor.teamId, toSeq);
	if (view === 'inline') {
		return { view: 'inline', parts: diffTipTapJsonToInlineParts(before, after) };
	}
	return { view: 'lines', lines: diffTipTapJsonToLines(before, after) };
}
