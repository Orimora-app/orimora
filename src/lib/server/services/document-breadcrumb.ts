/**
 * Document breadcrumb path resolution (documents.ts analysis §6, step 4).
 *
 * Pure read surface: walks the parent chain up to the owning collection and
 * returns the visible path. Analysis §3 flagged the original as entangling three
 * concerns in one loop (traversal + per-step authz + collection lookup); the
 * collection-crumb resolution is split out here so the walk reads as a walk.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { type DbOrTx as Db } from '#lib/server/db/index.ts';
import { documents, collections } from '#lib/server/db/schema/index.ts';
import { canReadDocument, canAccessCollection, type ReadAccessContext } from './access-control';

export interface BreadcrumbItem {
	id: string;
	title: string;
	type: 'collection' | 'document';
}

/** Cycle/runaway guard for the upward parent walk. */
const MAX_BREADCRUMB_DEPTH = 10;

/**
 * Resolves the owning collection into a leading crumb, or null when there is no
 * collection or the actor may not access it (A3-M-17). `access === undefined`
 * (system / no-actor) sees everything.
 */
async function resolveCollectionCrumb(
	db: Db,
	teamId: string,
	collectionId: string,
	access?: ReadAccessContext
): Promise<BreadcrumbItem | null> {
	if (access && !(await canAccessCollection(db, access, collectionId))) return null;

	const [col] = await db
		.select({ id: collections.id, name: collections.name })
		.from(collections)
		.where(
			and(
				eq(collections.id, collectionId),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt)
			)
		)
		.limit(1);

	return col ? { id: col.id, title: col.name, type: 'collection' } : null;
}

/**
 * Resolves the full breadcrumb path for a document:
 * Collection → (parent docs…) → current document title.
 *
 * Walks the parentDocumentId chain upward (max 10 levels to prevent cycles).
 */
export async function getDocumentBreadcrumb(
	db: Db,
	documentId: string,
	teamId: string,
	access?: ReadAccessContext
): Promise<BreadcrumbItem[]> {
	const crumbs: BreadcrumbItem[] = [];

	let currentId: string | null = documentId;
	let depth = 0;
	let collectionId: string | null = null;

	while (currentId && depth < MAX_BREADCRUMB_DEPTH) {
		const [row] = await db
			.select({
				id: documents.id,
				title: documents.title,
				parentDocumentId: documents.parentDocumentId,
				collectionId: documents.collectionId,
				createdById: documents.createdById,
			})
			.from(documents)
			.where(
				and(
					eq(documents.id, currentId),
					eq(documents.teamId, teamId),
					isNull(documents.deletedAt)
				)
			)
			.limit(1);

		if (!row) break;

		if (depth === 0) {
			// Skip the current doc itself from breadcrumb (it shows as the page title)
			collectionId = row.collectionId;
			currentId = row.parentDocumentId;
			depth++;
			continue;
		}

		// A3-M-17: omit an ancestor whose title the actor may not read (restricted
		// collection, no grant) — keep traversing so a readable grandparent still
		// shows. System admin / no-actor reads everything.
		const ancestorReadable = access ? await canReadDocument(db, access, row) : true;
		if (ancestorReadable) {
			crumbs.unshift({
				id: row.id,
				title: row.title ?? 'Untitled',
				type: 'document',
			});
		}

		collectionId = row.collectionId;
		currentId = row.parentDocumentId;
		depth++;
	}

	if (collectionId) {
		const collectionCrumb = await resolveCollectionCrumb(db, teamId, collectionId, access);
		if (collectionCrumb) crumbs.unshift(collectionCrumb);
	}

	return crumbs;
}
