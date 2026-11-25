import { and, asc, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents, yjsDocuments } from '#lib/server/db/schema/index.ts';
import { contentToYState } from './collab-load';

/** How many documents are read per round trip. */
const BATCH_SIZE = 50;
/** How many failing documents the report lists by default. */
const DEFAULT_MAX_LISTED = 100;
/** The schema's message is enough to find the cause; a body excerpt is not wanted. */
const MAX_REASON_LENGTH = 200;

export interface UnloadableDocument {
	id: string;
	title: string;
	/** Why the editor schema rejects the body. Never contains body text. */
	reason: string;
}

export interface CollabLoadReport {
	/** Documents that would be converted on their next open. */
	checked: number;
	unloadable: UnloadableDocument[];
	/** True when more documents fail than `unloadable` lists. */
	truncated: boolean;
}

/**
 * Finds the team's documents the editor could not open for editing.
 *
 * A document gets its Yjs state the first time it is opened, by converting the
 * stored body with the editor schema. A body the schema rejects (a node type a
 * later version dropped, content an import left behind) fails that conversion.
 * Such a document is shown read-only and refuses body commands; it is not lost,
 * and it is not replaced by an empty one. This check runs the same conversion
 * over every document that has no Yjs state yet, without storing anything, so
 * an admin learns about them before a user does.
 *
 * Reads only. Trashed documents and documents that already have a Yjs state
 * are not looked at: the first never open, the second never convert again.
 */
export async function findUnloadableDocuments(
	db: DbOrTx,
	teamId: string,
	options: { maxListed?: number } = {}
): Promise<CollabLoadReport> {
	const maxListed = options.maxListed ?? DEFAULT_MAX_LISTED;
	const report: CollabLoadReport = { checked: 0, unloadable: [], truncated: false };

	let after: string | null = null;
	for (;;) {
		const batch: Array<{ id: string; title: string; content: unknown }> = await db
			.select({ id: documents.id, title: documents.title, content: documents.content })
			.from(documents)
			.leftJoin(yjsDocuments, eq(yjsDocuments.documentId, documents.id))
			.where(
				and(
					eq(documents.teamId, teamId),
					isNull(documents.deletedAt),
					isNotNull(documents.content),
					isNull(yjsDocuments.documentId),
					after ? gt(documents.id, after) : undefined
				)
			)
			.orderBy(asc(documents.id))
			.limit(BATCH_SIZE);
		if (batch.length === 0) return report;

		for (const row of batch) {
			report.checked += 1;
			try {
				await contentToYState(row.content);
			} catch (err) {
				if (report.unloadable.length >= maxListed) {
					report.truncated = true;
					continue;
				}
				const message = err instanceof Error ? err.message : String(err);
				report.unloadable.push({
					id: row.id,
					title: row.title,
					reason: message.slice(0, MAX_REASON_LENGTH),
				});
			}
		}
		// The batch is not empty here (checked above), so it has a last row.
		after = batch[batch.length - 1]!.id;
	}
}
