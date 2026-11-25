/**
 * Document tree & ordering — the algorithmically dense part of the document
 * domain, extracted from the `documents.ts` monolith (analysis
 * audit/2026-06-29-documents-monolith-analysis.md §6). Owns the recursive-CTE
 * tree primitives (descendant listing, ancestor/cycle guard, collection cascade,
 * sibling renumber) and the two tree-mutating operations (move, drag-reorder).
 *
 * The cascade-delete (`deleteDocument`) and deep-copy (`copyDocument`) live in
 * `documents.ts` but reuse the primitives here (`listActiveDescendantIds`,
 * `isAncestor`) — the only cross-module bridge.
 *
 * Purely tree/ordering logic — no content, template, projection or backlink
 * concerns. All raw SQL uses bound parameters (no injection surface).
 */
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { type DbOrTx as Db } from '#lib/server/db/index.ts';
import { documents, collections } from '#lib/server/db/schema/index.ts';
import { assertResourceAccess, canAccessCollection, type ServiceActor } from './access-control';

export interface MoveDocumentInput {
	/** `undefined` keeps/inherits (a provided parent's collection wins); `null` = no collection. */
	collectionId?: string | null;
	/** `undefined` keeps the current parent; `null` = top-level. */
	parentDocumentId?: string | null;
}

/** Minimum float gap before sibling re-numbering is triggered. */
const REINDEX_THRESHOLD = 1;

/**
 * Lists the ids of all ACTIVE (non-deleted) descendants of a document via a
 * recursive CTE (depth-capped at 500). Excludes the root and any already-trashed
 * branch — so cascade-delete and collection-cascade don't drag manually-trashed
 * children back into the operation. Team-scoped, bound parameters only.
 */
export async function listActiveDescendantIds(
	db: Db,
	rootId: string,
	teamId: string
): Promise<string[]> {
	const result = await db.execute(sql`
		WITH RECURSIVE subtree(id, depth) AS (
			SELECT id, 0
			FROM documents
			WHERE id = ${rootId} AND team_id = ${teamId} AND deleted_at IS NULL
			UNION
			SELECT d.id, s.depth + 1
			FROM documents d
			INNER JOIN subtree s ON d.parent_document_id = s.id
			WHERE d.team_id = ${teamId} AND d.deleted_at IS NULL AND s.depth < 500
		)
		SELECT id FROM subtree WHERE id <> ${rootId}
	`);
	const rows = result as unknown as Array<{ id: string }>;
	return rows.map((r) => r.id);
}

/**
 * Returns `true` when `ancestorId` is an ancestor of `descendantId` using a
 * recursive CTE. Used for cycle-prevention before "into" drops / re-parenting.
 *
 * Safety: UNION (not UNION ALL) prevents infinite loops if a cycle already
 * exists in the database. The depth is additionally capped at 500 via a counter
 * column so a pre-existing cycle never causes a runaway query.
 */
export async function isAncestor(
	db: Db,
	ancestorId: string,
	descendantId: string,
	teamId: string
): Promise<boolean> {
	const result = await db.execute(sql`
		WITH RECURSIVE ancestors(id, parent_document_id, depth) AS (
			SELECT id, parent_document_id, 0
			FROM documents
			WHERE id = ${descendantId} AND team_id = ${teamId}
			UNION
			SELECT d.id, d.parent_document_id, a.depth + 1
			FROM documents d
			INNER JOIN ancestors a ON d.id = a.parent_document_id
			WHERE d.team_id = ${teamId} AND a.depth < 500
		)
		SELECT 1 AS found FROM ancestors WHERE id = ${ancestorId} LIMIT 1
	`);
	return (result as unknown[]).length > 0;
}

/**
 * Children must always live in the same collection as their parent. After a
 * document is re-homed into a new collection, push that collectionId onto every
 * active descendant so the whole subtree travels together. Parent relationships
 * are left untouched — only collectionId follows the moved root, so the tree
 * shape is preserved in the destination collection. Already-trashed branches are
 * skipped (listActiveDescendantIds excludes them), matching cascade-delete.
 *
 * Caller is responsible for running this inside the same transaction as the
 * root's update so the move stays atomic.
 */
async function propagateCollectionToDescendants(
	db: Db,
	rootId: string,
	collectionId: string | null,
	teamId: string
): Promise<void> {
	const descendantIds = await listActiveDescendantIds(db, rootId, teamId);
	if (descendantIds.length === 0) return;
	await db
		.update(documents)
		.set({ collectionId, updatedAt: new Date() })
		.where(
			and(
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt),
				inArray(documents.id, descendantIds)
			)
		);
}

/**
 * Re-numbers all siblings of a document level so sortOrder values are evenly
 * spaced at multiples of 1000. Called automatically when the midpoint gap
 * shrinks below REINDEX_THRESHOLD.
 *
 * Performance: collapses the previous N parallel UPDATE statements into a
 * single `UPDATE ... SET sortOrder = CASE id WHEN ... END` so that 200 siblings
 * cost one round-trip instead of 200, and Postgres rewrites the rows in one
 * pass (touches the same index page only once).
 */
export async function renumberSiblings(
	db: Db,
	parentDocumentId: string | null,
	collectionId: string | null,
	teamId: string
): Promise<void> {
	const sibs = await db
		.select({ id: documents.id })
		.from(documents)
		.where(
			and(
				eq(documents.teamId, teamId),
				parentDocumentId
					? eq(documents.parentDocumentId, parentDocumentId)
					: isNull(documents.parentDocumentId),
				collectionId
					? eq(documents.collectionId, collectionId)
					: isNull(documents.collectionId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt)
			)
		)
		.orderBy(asc(documents.sortOrder), asc(documents.createdAt));

	if (sibs.length === 0) return;

	// Build CASE WHEN id = $1 THEN $2 WHEN id = $3 THEN $4 ... END.
	// drizzle's `sql` template auto-parameterises every interpolation, so
	// IDs and values are still passed as bind parameters — never inlined.
	const cases = sibs.map(
		(s, i) => sql`WHEN ${documents.id} = ${s.id} THEN ${(i + 1) * 1000}::double precision`
	);
	await db
		.update(documents)
		.set({ sortOrder: sql`CASE ${sql.join(cases, sql` `)} END` })
		.where(
			and(
				eq(documents.teamId, teamId),
				inArray(
					documents.id,
					sibs.map((s) => s.id)
				)
			)
		);
}

/**
 * Moves a document to a different collection and/or parent.
 *
 * F-06-011: requires `ServiceActor` so `assertResourceAccess` can enforce the
 * per-document ACL (write permission + capability check). Every other document
 * mutation already does this; `moveDocument` was the sole exception.
 *
 * Validates BEFORE writing:
 *  - actor has write access to the document being moved
 *  - target collection (if any) must belong to the same team
 *  - target parent (if any) must belong to the same team
 *  - the new parent cannot be the document itself or any of its descendants
 *
 * Returns null when any precondition fails (caller should surface as 404/400).
 * Throws `AccessDeniedError` when the ACL check fails — callers must map via
 * `mapAccessDeniedError`.
 */
export async function moveDocument(
	db: Db,
	actor: ServiceActor,
	id: string,
	input: MoveDocumentInput
) {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});

	const teamId = actor.teamId;

	if (input.parentDocumentId === id) return null;

	if (input.collectionId !== undefined && input.collectionId !== null) {
		const [col] = await db
			.select({ id: collections.id })
			.from(collections)
			.where(
				and(
					eq(collections.id, input.collectionId),
					eq(collections.teamId, teamId),
					isNull(collections.deletedAt)
				)
			)
			.limit(1);
		if (!col) return null;

		// L-5: don't let a document be moved INTO a restricted collection the
		// actor was excluded from. Read-visibility gate (not the strict write
		// model) so moves into shared unrestricted collections keep working.
		// Returning null surfaces as the same 404 as a non-existent destination.
		if (!(await canAccessCollection(db, actor, input.collectionId))) return null;
	}

	if (input.parentDocumentId !== undefined && input.parentDocumentId !== null) {
		const [parent] = await db
			.select({ id: documents.id, collectionId: documents.collectionId })
			.from(documents)
			.where(
				and(
					eq(documents.id, input.parentDocumentId),
					eq(documents.teamId, teamId),
					isNull(documents.deletedAt),
					isNull(documents.archivedAt)
				)
			)
			.limit(1);
		if (!parent) return null;

		// Cycle guard — cannot move a document under one of its own descendants.
		if (await isAncestor(db, id, input.parentDocumentId, teamId)) return null;

		// If both parent and collection are provided they must agree; if only
		// parent is provided, inherit its collection so the tree stays consistent.
		if (input.collectionId === undefined) {
			input = { ...input, collectionId: parent.collectionId };
		} else if (
			input.collectionId !== null &&
			parent.collectionId !== null &&
			input.collectionId !== parent.collectionId
		) {
			return null;
		}
	}

	return db.transaction(async (tx) => {
		const [updated] = await tx
			.update(documents)
			.set({ ...input, updatedAt: new Date() })
			.where(
				and(eq(documents.id, id), eq(documents.teamId, teamId), isNull(documents.deletedAt))
			)
			.returning({
				id: documents.id,
				collectionId: documents.collectionId,
				parentDocumentId: documents.parentDocumentId,
			});
		if (!updated) return null;

		// The whole subtree follows the moved root into the new collection.
		if (input.collectionId !== undefined) {
			await propagateCollectionToDescendants(tx, id, updated.collectionId, teamId);
		}

		return updated;
	});
}

/**
 * Reorders or re-parents a document.
 *
 * position:
 *   'before' | 'after' — reorder within the same parent/collection
 *   'into'             — make the document a child of `targetId` (appended last)
 *
 * Cycle-prevention: if 'into' would create an ancestor cycle, returns null.
 * Auto re-index: if the new float gap is < REINDEX_THRESHOLD, sibling sortOrders
 * are renumbered to multiples of 1000 after the move.
 *
 * Authz (D-1): a tree mutation is a WRITE on `id` — enforce capability + per-
 * resource ACL via `assertResourceAccess`, not just the route capability (else any
 * member with `document.create` could re-parent documents they cannot write — IDOR,
 * the same gap `moveDocument` closed in F-06-011).
 */
export async function reorderDocument(
	db: Db,
	actor: ServiceActor,
	id: string,
	targetId: string,
	position: 'before' | 'after' | 'into'
): Promise<{ id: string; sortOrder: number } | null> {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});
	const teamId = actor.teamId;

	// ── "into" branch ─────────────────────────────────────────────────────────
	if (position === 'into') {
		// Cycle guard runs before the transaction to avoid holding a lock
		// during the (potentially slower) recursive CTE.
		if (await isAncestor(db, id, targetId, teamId)) return null;

		// Wrap the remaining read-then-write in a transaction so no concurrent
		// request can introduce a cycle or change the child list between reads.
		return db.transaction(async (tx) => {
			const [target] = await tx
				.select({ id: documents.id, collectionId: documents.collectionId })
				.from(documents)
				.where(
					and(
						eq(documents.id, targetId),
						eq(documents.teamId, teamId),
						isNull(documents.deletedAt)
					)
				);
			if (!target) return null;

			// Place after the current last child of target
			const [lastChild] = await tx
				.select({ sortOrder: documents.sortOrder })
				.from(documents)
				.where(
					and(
						eq(documents.parentDocumentId, targetId),
						eq(documents.teamId, teamId),
						isNull(documents.deletedAt),
						isNull(documents.archivedAt)
					)
				)
				.orderBy(desc(documents.sortOrder))
				.limit(1);

			const newSortOrder = (lastChild?.sortOrder ?? 0) + 1000;

			const [updated] = await tx
				.update(documents)
				.set({
					parentDocumentId: targetId,
					collectionId: target.collectionId,
					sortOrder: newSortOrder,
					updatedAt: new Date(),
				})
				.where(and(eq(documents.id, id), eq(documents.teamId, teamId)))
				.returning({ id: documents.id, sortOrder: documents.sortOrder });

			if (!updated) return null;

			// "into" can cross collections — drag the subtree along with the root.
			await propagateCollectionToDescendants(tx, id, target.collectionId, teamId);

			return updated;
		});
	}

	// ── before/after branch ───────────────────────────────────────────────────
	// IMPORTANT: positions are interpreted relative to the TARGET's parent /
	// collection — not the dragged doc's. Dropping A `before` B means "make A
	// a sibling of B, ordered before it", regardless of where A lived before.
	// This enables cross-parent / cross-collection reordering via DnD.

	const [target] = await db
		.select({
			id: documents.id,
			parentDocumentId: documents.parentDocumentId,
			collectionId: documents.collectionId,
		})
		.from(documents)
		.where(
			and(
				eq(documents.id, targetId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	if (!target) return null;

	const newParentId = target.parentDocumentId;
	const newCollectionId = target.collectionId;

	// Cycle guard: if the new parent sits inside id's subtree we'd create
	// a loop. Only the CTE can answer that — skip when joining root level.
	if (newParentId && (await isAncestor(db, id, newParentId, teamId))) return null;

	const siblings = await db
		.select({ id: documents.id, sortOrder: documents.sortOrder })
		.from(documents)
		.where(
			and(
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt),
				newParentId
					? eq(documents.parentDocumentId, newParentId)
					: isNull(documents.parentDocumentId),
				newCollectionId
					? eq(documents.collectionId, newCollectionId)
					: isNull(documents.collectionId),
				ne(documents.id, id)
			)
		)
		.orderBy(asc(documents.sortOrder), asc(documents.createdAt));

	const targetIdx = siblings.findIndex((s) => s.id === targetId);
	if (targetIdx === -1) return null;

	const targetSibling = siblings[targetIdx];
	if (!targetSibling) return null;
	let newSortOrder: number;
	let gapNeighbourSortOrder: number;

	if (position === 'before') {
		const prev = siblings[targetIdx - 1] ?? null;
		newSortOrder = prev
			? (prev.sortOrder + targetSibling.sortOrder) / 2
			: targetSibling.sortOrder - 1000;
		gapNeighbourSortOrder = prev?.sortOrder ?? newSortOrder - 1001;
	} else {
		const next = siblings[targetIdx + 1] ?? null;
		newSortOrder = next
			? (targetSibling.sortOrder + next.sortOrder) / 2
			: targetSibling.sortOrder + 1000;
		gapNeighbourSortOrder = next?.sortOrder ?? newSortOrder + 1001;
	}

	// Atomic update — parent + collection + sortOrder must all change in
	// lockstep for cross-parent moves, and the optional renumber must see
	// the just-updated row.
	return db.transaction(async (tx) => {
		const [updated] = await tx
			.update(documents)
			.set({
				sortOrder: newSortOrder,
				parentDocumentId: newParentId,
				collectionId: newCollectionId,
				updatedAt: new Date(),
			})
			.where(and(eq(documents.id, id), eq(documents.teamId, teamId)))
			.returning({ id: documents.id, sortOrder: documents.sortOrder });

		if (!updated) return null;

		// before/after can land the doc in the target's collection — keep its
		// whole subtree together by following the new collection.
		await propagateCollectionToDescendants(tx, id, newCollectionId, teamId);

		if (Math.abs(newSortOrder - gapNeighbourSortOrder) < REINDEX_THRESHOLD) {
			await renumberSiblings(tx, newParentId, newCollectionId, teamId);
		}

		return updated;
	});
}
