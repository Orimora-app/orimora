import { eq, and, ne, isNull } from 'drizzle-orm';
import { documentLinks, documents } from '#lib/server/db/schema/index.ts';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { resolveDocumentReadFilter, type ReadAccessContext } from './access-control';
/**
 * Matches internal document references inside serialised document content, in
 * both forms that the editor produces:
 *   - `/doc/<uuid>` — href of a manually inserted Link mark
 *   - `doc:<uuid>`  — the `id` attribute of an @-mention node (suggest.mentions
 *     returns document items as `doc:<uuid>`)
 * Without the `doc:` branch, document links created via @-mention never produced
 * a backlink row, so the backlinks panel stayed empty.
 */
const DOC_LINK_RE =
	/(?:\/doc\/|doc:)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

/**
 * Extracts all internal document IDs linked inside the given content string.
 */
function extractLinkedIds(content: string | null): string[] {
	if (!content) return [];
	const ids = new Set<string>();
	let match: RegExpExecArray | null;
	DOC_LINK_RE.lastIndex = 0;
	while ((match = DOC_LINK_RE.exec(content)) !== null) {
		const captured = match[1];
		if (captured) ids.add(captured.toLowerCase());
	}
	return [...ids];
}

/**
 * Rebuilds outgoing links for a single document.
 * Deletes stale entries, inserts new ones in one transaction.
 */
export async function updateDocumentLinks(
	db: Db,
	sourceId: string,
	teamId: string,
	content: string | null
): Promise<void> {
	const linkedIds = extractLinkedIds(content).filter((id) => id !== sourceId);

	// Delete all existing outgoing links from this source
	await db.delete(documentLinks).where(eq(documentLinks.sourceId, sourceId));

	if (linkedIds.length === 0) return;

	// Verify that all target IDs belong to this team (security: no cross-team links)
	// and are not trashed — a soft-deleted document is not a valid link target (P0-2).
	const validTargets = await db
		.select({ id: documents.id })
		.from(documents)
		.where(and(eq(documents.teamId, teamId), isNull(documents.deletedAt)));

	const validSet = new Set(validTargets.map((r) => r.id));
	const toInsert = linkedIds.filter((id) => validSet.has(id));

	if (toInsert.length === 0) return;

	await db
		.insert(documentLinks)
		.values(toInsert.map((targetId) => ({ sourceId, targetId, teamId })))
		.onConflictDoNothing();
}

export interface BacklinkEntry {
	id: string;
	title: string;
	emoji: string | null;
}

/**
 * Returns all documents that link TO the given document (backlinks / "referenced by").
 */
export async function getBacklinks(
	db: Db,
	documentId: string,
	teamId: string,
	access?: ReadAccessContext
): Promise<BacklinkEntry[]> {
	// A3-H-13: only return source documents the actor may read — a restricted
	// source-doc title must not leak to an excluded member via the panel.
	const accessFilter = await resolveDocumentReadFilter(db, access);
	const rows = await db
		.select({
			id: documents.id,
			title: documents.title,
			emoji: documents.emoji,
		})
		.from(documentLinks)
		.innerJoin(documents, eq(documentLinks.sourceId, documents.id))
		.where(
			and(
				eq(documentLinks.targetId, documentId),
				eq(documentLinks.teamId, teamId),
				ne(documents.id, documentId),
				// A trashed source document must not surface in the panel (P0-1).
				isNull(documents.deletedAt),
				accessFilter
			)
		);

	return rows.map((r) => ({
		id: r.id,
		title: r.title ?? 'Untitled',
		emoji: r.emoji,
	}));
}
