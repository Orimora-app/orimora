import { and, eq, isNotNull, inArray } from 'drizzle-orm';
import { attachments, documents, documentHistoryImageRefs } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import { getStorage, storageKeyFromUrl } from '#lib/server/services/storage/index.ts';
import { forgetUpload } from '#lib/server/services/storage-quota.ts';
import { collectLocalImageSrcs } from '#lib/server/services/attachment-export.ts';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';

/** Default grace before a stably-unreferenced attachment is swept: 48h. */
const DEREFERENCE_GRACE_MS = 48 * 60 * 60 * 1000;

/**
 * TD-3 capture side: records every local image src in `content` into
 * `document_history_image_refs` (idempotent — ON CONFLICT DO NOTHING on the
 * (document, url) unique). Called from `persistContent`, the single content
 * writer, so any state the collaborative history can restore has its images
 * registered here BEFORE the src can vanish from the live content. team_id is
 * resolved from the document row; an unknown documentId writes nothing
 * (fail-safe), and content without local images costs zero queries.
 */
export async function recordHistoryImageRefs(
	db: Db,
	documentId: string,
	content: unknown
): Promise<void> {
	const srcs = collectLocalImageSrcs(content);
	if (srcs.length === 0) return;
	const [doc] = await db
		.select({ teamId: documents.teamId })
		.from(documents)
		.where(eq(documents.id, documentId))
		.limit(1);
	if (!doc) return;
	await db
		.insert(documentHistoryImageRefs)
		.values(srcs.map((urlPath) => ({ teamId: doc.teamId, documentId, urlPath })))
		.onConflictDoNothing();
}

export interface SweepDereferencedReport {
	teamsScanned: number;
	/** Newly flagged as unreferenced this run. */
	marked: number;
	/** Re-appeared in content → flag cleared. */
	cleared: number;
	/** Rows actually deleted (always 0 when `dryRun`). */
	deleted: number;
	/** Rows that met the grace + unreferenced criteria — the dry-run signal. */
	wouldDelete: number;
}

/**
 * Mark-and-sweep GC for image attachments that are still linked to a document
 * (`documentId IS NOT NULL`) but whose URL no longer appears in ANY of the team's
 * document content — the "removed in the editor, file left behind" leak.
 * Complements `purgeOrphanedAttachments`, which only handles `documentId IS NULL`
 * rows from permanently-deleted documents.
 *
 * Correctness depends on `documents.content` being current. The collab store
 * hook (`storeCollabDocument`, through `commitBody`) keeps it so — without it the
 * live Yjs state could hold an image this sweep would wrongly consider unreferenced.
 *
 * Two phases, fail-safe (in doubt: keep the file):
 *  - Mark: build a team-wide reference set from all documents (incl. trash +
 *    archived, which are restorable). Flag candidates whose URL is absent
 *    (`unreferenced_since = now`); clear the flag for any that
 *    reappeared. Team-wide is essential — an image can be referenced from a
 *    document other than the one it is linked to (copy/paste, `copyDocument`).
 *  - Sweep: delete only rows flagged longer than `graceMs`, file first then row,
 *    so a failed unlink leaves the row for the next run to retry.
 *
 * `dryRun` keeps the mark/clear flag maintenance (so the grace clock runs across
 * the rollout) but suppresses every destructive delete, reporting `wouldDelete`.
 */
export async function sweepDereferencedAttachments(
	db: Db,
	opts?: { dryRun?: boolean; graceMs?: number; now?: number; teamId?: string }
): Promise<SweepDereferencedReport> {
	const graceMs = opts?.graceMs ?? DEREFERENCE_GRACE_MS;
	const now = opts?.now ?? Date.now();
	const dryRun = opts?.dryRun ?? false;
	const report: SweepDereferencedReport = {
		teamsScanned: 0,
		marked: 0,
		cleared: 0,
		deleted: 0,
		wouldDelete: 0,
	};

	// Only teams with at least one linked attachment are worth scanning. A caller
	// may scope the run to a single team (the cron sweeps all teams).
	const teamRows = opts?.teamId
		? [{ teamId: opts.teamId }]
		: await db
				.selectDistinct({ teamId: attachments.teamId })
				.from(attachments)
				.where(isNotNull(attachments.documentId));

	const storage = getStorage();

	for (const { teamId } of teamRows) {
		report.teamsScanned++;

		// Reference set: every local image src referenced by any document (incl.
		// trash + archived) in this team, UNIONed with the captured-refs index
		// (TD-3, fixed): srcs that only live in a PAST collaborative-history state
		// are registered in `document_history_image_refs` at persistContent time,
		// so restoring a point-in-time cannot yield a broken image.
		//
		// Residual gap, accepted: history states written BEFORE the index existed
		// (pre-0100 deploys) have no captured refs — the binary Yjs log cannot be
		// scanned retroactively. The live content of every document is protected
		// either way.
		const refSet = new Set<string>();
		const docRows = await db
			.select({ content: documents.content })
			.from(documents)
			.where(eq(documents.teamId, teamId));
		for (const r of docRows)
			for (const src of collectLocalImageSrcs(r.content)) refSet.add(src);
		const historyRefs = await db
			.select({ urlPath: documentHistoryImageRefs.urlPath })
			.from(documentHistoryImageRefs)
			.where(eq(documentHistoryImageRefs.teamId, teamId));
		for (const r of historyRefs) refSet.add(r.urlPath);

		const candidates = await db
			.select({
				id: attachments.id,
				url: attachments.url,
				unreferencedSince: attachments.unreferencedSince,
			})
			.from(attachments)
			.where(and(eq(attachments.teamId, teamId), isNotNull(attachments.documentId)));

		const toClear: string[] = [];
		const toMark: string[] = [];
		const toSweep: { id: string; url: string }[] = [];

		for (const att of candidates) {
			if (refSet.has(att.url)) {
				if (att.unreferencedSince !== null) toClear.push(att.id);
				continue;
			}
			if (att.unreferencedSince === null) {
				toMark.push(att.id);
			} else if (now - att.unreferencedSince.getTime() >= graceMs) {
				toSweep.push({ id: att.id, url: att.url });
			}
		}

		// Flag maintenance runs even in dryRun so the grace clock advances.
		if (toClear.length > 0) {
			await db
				.update(attachments)
				.set({ unreferencedSince: null })
				.where(inArray(attachments.id, toClear));
		}
		report.cleared += toClear.length;

		if (toMark.length > 0) {
			await db
				.update(attachments)
				.set({ unreferencedSince: new Date(now) })
				.where(inArray(attachments.id, toMark));
		}
		report.marked += toMark.length;

		report.wouldDelete += toSweep.length;
		if (dryRun || toSweep.length === 0) continue;

		const deletedIds: string[] = [];
		for (const att of toSweep) {
			try {
				await storage.delete(storageKeyFromUrl(att.url));
				await forgetUpload(db, att.url);
				deletedIds.push(att.id);
			} catch (err) {
				// Fail-safe: leave the row so the next run retries — never delete the
				// row without having removed the file.
				logger.error('Failed to delete dereferenced attachment file', {
					attachmentId: att.id,
					error: err,
				});
			}
		}
		if (deletedIds.length > 0) {
			await db.delete(attachments).where(inArray(attachments.id, deletedIds));
		}
		report.deleted += deletedIds.length;
	}

	if (report.wouldDelete > 0 || report.deleted > 0 || report.marked > 0) {
		logger.info('Dereferenced-attachment sweep complete', { ...report, dryRun });
	}
	return report;
}
