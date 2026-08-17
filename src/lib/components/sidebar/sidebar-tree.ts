/**
 * Pure tree-mutation helpers used by Sidebar.svelte for optimistic DnD updates.
 *
 * The sidebar mirrors the server-provided `collections` prop into a local
 * `$state` so a successful drop can be reflected instantly — without waiting
 * for the POST + invalidate roundtrip (~150–300 ms). These helpers are the
 * client-side equivalent of `reorderDocument` in the documents service.
 *
 * All functions are pure (no I/O, no Svelte reactivity) so they're trivial
 * to unit-test, which is important because tree-mutation bugs would manifest
 * as ghost docs, duplicates, or vanished branches in the UI.
 */

import type { DocumentItem } from './sidebar-types';

/** Minimal shape — accepts CollectionItem from Sidebar without importing. */
export interface CollectionWithDocs {
	id: string;
	documents: DocumentItem[];
}

/** Where in the tree a doc sits. Returned by `findDocLocation`. */
export interface DocLocation {
	collectionId: string;
	parentArray: DocumentItem[];
	index: number;
	doc: DocumentItem;
}

/** What the user dropped. Matches the two `kind`s the Pragmatic-DnD monitor produces. */
export type OptimisticDrop =
	| { type: 'reorder'; targetId: string; position: 'before' | 'after' | 'into' }
	| { type: 'collection'; collectionId: string };

/**
 * Deep-clone a collections array. Required before in-place mutation —
 * Svelte 5 reactivity tracks references, so mutating the same array won't
 * trigger re-renders of children.
 */
export function cloneCollections<T extends CollectionWithDocs>(collections: T[]): T[] {
	return collections.map((c) => ({ ...c, documents: cloneDocs(c.documents) }));
}

function cloneDocs(docs: DocumentItem[]): DocumentItem[] {
	return docs.map((d) => ({ ...d, children: cloneDocs(d.children) }));
}

/**
 * Locate a document anywhere in the tree by id. Returns null when not found.
 * The returned `parentArray` is a *reference* into the input — useful for
 * follow-up mutations (splice, push) without re-walking the tree.
 */
export function findDocLocation(collections: CollectionWithDocs[], id: string): DocLocation | null {
	for (const col of collections) {
		const found = findInDocs(col.documents, id, col.id);
		if (found) return found;
	}
	return null;
}

function findInDocs(docs: DocumentItem[], id: string, collectionId: string): DocLocation | null {
	for (let i = 0; i < docs.length; i++) {
		const doc = docs[i];
		if (!doc) continue;
		if (doc.id === id) {
			return { collectionId, parentArray: docs, index: i, doc };
		}
		const found = findInDocs(doc.children, id, collectionId);
		if (found) return found;
	}
	return null;
}

/**
 * Apply an optimistic drop to `collections`. Returns a new array (input is
 * never mutated). Returns the input unchanged when the move is invalid:
 *   - source not found
 *   - target not found (for `reorder` drops)
 *   - target collection not found (for `collection` drops)
 *   - source is an ancestor of target (cycle — caught here so the UI
 *     never shows an impossible state, and the server is never asked
 *     for it)
 *   - source-into-self
 *
 * The function never throws — bad inputs degrade gracefully so the UI stays
 * consistent even if the server-side and client-side trees disagree.
 */
export function applyOptimisticDrop<T extends CollectionWithDocs>(
	collections: T[],
	draggedId: string,
	drop: OptimisticDrop
): T[] {
	if (drop.type === 'reorder' && drop.targetId === draggedId) return collections;

	const next = cloneCollections(collections);

	const sourceLoc = findDocLocation(next, draggedId);
	if (!sourceLoc) return collections;

	if (drop.type === 'reorder') {
		// Cycle prevention BEFORE removal — otherwise we'd mutate then bail.
		if (containsId(sourceLoc.doc.children, drop.targetId)) return collections;
	}

	// Remove from old location. NOTE: this invalidates targetLoc.index when
	// the target lives in the same parentArray as the source AND is positioned
	// after it. We re-find the target after removal to dodge that footgun.
	sourceLoc.parentArray.splice(sourceLoc.index, 1);
	const movedDoc = sourceLoc.doc;

	if (drop.type === 'collection') {
		const targetCol = next.find((c) => c.id === drop.collectionId);
		if (!targetCol) return collections;
		movedDoc.parentDocumentId = null;
		movedDoc.collectionId = drop.collectionId;
		targetCol.documents.push(movedDoc);
		return next;
	}

	// reorder
	const targetLoc = findDocLocation(next, drop.targetId);
	if (!targetLoc) return collections;

	if (drop.position === 'into') {
		movedDoc.parentDocumentId = targetLoc.doc.id;
		movedDoc.collectionId = targetLoc.collectionId;
		targetLoc.doc.children.push(movedDoc);
		return next;
	}

	// before / after — insert into target's parent array
	movedDoc.parentDocumentId = targetLoc.doc.parentDocumentId;
	movedDoc.collectionId = targetLoc.collectionId;
	const insertIdx = drop.position === 'before' ? targetLoc.index : targetLoc.index + 1;
	targetLoc.parentArray.splice(insertIdx, 0, movedDoc);

	return next;
}

/** Recursive ancestor check used by the cycle guard. */
function containsId(nodes: DocumentItem[], id: string): boolean {
	for (const n of nodes) {
		if (n.id === id) return true;
		if (containsId(n.children, id)) return true;
	}
	return false;
}

/**
 * Collection-reorder insertion: places `draggedId` immediately above
 * (`edge: 'top'`) or below (`edge: 'bottom'`) `targetId` — exactly where the
 * drop-indicator line was drawn. The naive splice-at-old-index approach landed
 * one position off when dragging upward (target index computed before the
 * dragged id was removed). Returns a fresh array; unchanged content when
 * either id is missing or dragged === target.
 */
export function insertRelativeTo(
	order: readonly string[],
	draggedId: string,
	targetId: string,
	edge: 'top' | 'bottom'
): string[] {
	if (draggedId === targetId || !order.includes(draggedId) || !order.includes(targetId)) {
		return [...order];
	}
	const next = order.filter((id) => id !== draggedId);
	const at = next.indexOf(targetId) + (edge === 'bottom' ? 1 : 0);
	next.splice(at, 0, draggedId);
	return next;
}
