/**
 * Document copy & duplicate cluster (documents.ts analysis §6, step 3).
 *
 * The two "create a new document from an existing one" flows: `duplicateDocument`
 * (shallow, in place) and `copyDocument` (relocatable, optionally deep). Both
 * share one authorization contract — `read` on the source + the `document.create`
 * capability — because a copy is a read+create flow, not a mutation of the source
 * (so a `read_only` member may fork a private doc into their own writable copy,
 * but a pure viewer without `document.create` cannot exfiltrate via copy).
 *
 * Both maintain the backlink index for every newly created node (A3-H-20): a
 * copied body carries the source's links, so the copy needs its own index entry.
 */
import { and, eq, isNull, asc, desc } from 'drizzle-orm';
import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
import { documents, collections } from '#lib/server/db/schema/index.ts';
import { assertResourceAccess, canAccessCollection, type ServiceActor } from './access-control';
import { isAncestor } from './document-tree';
import { updateDocumentLinks } from './backlinks';

/**
 * Duplicates a document (shallow copy, no children). ADR 0003 § 7 — requires
 * `read` access on the source (any explicit ACL grant is enough; a member
 * with `read_only` on the original may still create a personal copy) AND the
 * `document.create` capability so the actor is allowed to create new docs in
 * the team. Closes F-03-023 (route had only `requireAuth`, allowing readers
 * to fork private docs into their own writable copy).
 *
 * Note: We deliberately don't gate on `write` for the source — duplicating
 * mirrors a read+create flow, not a destructive mutation. The cap-check is
 * the authority that prevents pure viewers (no `document.create`) from
 * exfiltrating content via copy.
 */
export async function duplicateDocument(db: Db, actor: ServiceActor, id: string) {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'read', {
		capability: 'document.create',
	});

	const [source] = await db
		.select()
		.from(documents)
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	if (!source) return null;

	const copy = firstRowOrThrow(
		await db
			.insert(documents)
			.values({
				title: `${source.title ?? 'Untitled'} (copy)`,
				content: source.content,
				text: source.text,
				emoji: source.emoji,
				collectionId: source.collectionId,
				parentDocumentId: source.parentDocumentId,
				teamId: actor.teamId,
				createdById: actor.userId,
				sortOrder: (source.sortOrder ?? 0) + 1,
				fullWidth: source.fullWidth,
			})
			.returning(),
		'duplicateDocument'
	);

	// D-5 / A3-H-20: the copy inherits the source's links — index them so its
	// backlinks resolve. `copyDocument` already does this per node; duplicate
	// previously skipped it, leaving shallow copies with a stale (empty) index.
	await updateDocumentLinks(
		db,
		copy.id,
		actor.teamId,
		copy.content ? JSON.stringify(copy.content) : null
	);

	return copy ?? null;
}

export interface CopyDocumentInput {
	/** Target collection. `undefined` inherits the source's; `null` = no collection (root). */
	collectionId?: string | null;
	/** Target parent. `undefined` inherits the source's; `null` = top-level. */
	parentDocumentId?: string | null;
	/** Override the copy's title; defaults to `"<source title> (copy)"`. */
	title?: string;
	/** Recursively copy the document's descendant subtree. Default `false`. */
	includeChildren?: boolean;
}

/**
 * Copies a document — optionally its whole subtree — to a target location.
 *
 * Generalises `duplicateDocument` for sync scenarios: it can target a different
 * collection/parent and, with `includeChildren`, deep-copies descendants,
 * re-parenting each copy under its copied parent. Same gate as duplicate (read
 * the source + `document.create` capability). The subtree is written in a single
 * transaction so a mid-way failure leaves no partial copy.
 *
 * Returns the new root document, or null when a precondition fails (source
 * missing, target collection/parent not in the team or inaccessible, or — for a
 * deep copy — the target parent is the source itself or one of its descendants).
 */
export async function copyDocument(
	db: Db,
	actor: ServiceActor,
	id: string,
	input: CopyDocumentInput = {}
) {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'read', {
		capability: 'document.create',
	});

	const teamId = actor.teamId;

	type DocRow = typeof documents.$inferSelect;
	const [source] = (await db
		.select()
		.from(documents)
		.where(and(eq(documents.id, id), eq(documents.teamId, teamId), isNull(documents.deletedAt)))
		.limit(1)) as DocRow[];
	if (!source) return null;

	const targetCollectionId =
		input.collectionId === undefined ? source.collectionId : input.collectionId;
	const targetParentId =
		input.parentDocumentId === undefined ? source.parentDocumentId : input.parentDocumentId;

	// Target collection must exist in the team and be accessible (mirror moveDocument).
	if (targetCollectionId !== null) {
		const [col] = await db
			.select({ id: collections.id })
			.from(collections)
			.where(
				and(
					eq(collections.id, targetCollectionId),
					eq(collections.teamId, teamId),
					isNull(collections.deletedAt)
				)
			)
			.limit(1);
		if (!col) return null;
		if (!(await canAccessCollection(db, actor, targetCollectionId))) return null;
	}

	// Target parent must exist in the team; for a deep copy it must not sit inside
	// the source subtree (else the recursion would copy into its own output).
	if (targetParentId !== null) {
		const [parent] = await db
			.select({ id: documents.id })
			.from(documents)
			.where(
				and(
					eq(documents.id, targetParentId),
					eq(documents.teamId, teamId),
					isNull(documents.deletedAt),
					isNull(documents.archivedAt)
				)
			)
			.limit(1);
		if (!parent) return null;
		if (
			input.includeChildren &&
			(targetParentId === id || (await isAncestor(db, id, targetParentId, teamId)))
		) {
			return null;
		}
	}

	const rootTitle = input.title?.trim() || `${source.title ?? 'Untitled'} (copy)`;

	return db.transaction(async (tx) => {
		// Place the new root after the last sibling in the target location.
		const [maxRow] = await tx
			.select({ sortOrder: documents.sortOrder })
			.from(documents)
			.where(
				and(
					eq(documents.teamId, teamId),
					targetCollectionId
						? eq(documents.collectionId, targetCollectionId)
						: isNull(documents.collectionId),
					targetParentId
						? eq(documents.parentDocumentId, targetParentId)
						: isNull(documents.parentDocumentId),
					isNull(documents.deletedAt)
				)
			)
			.orderBy(desc(documents.sortOrder))
			.limit(1);
		const rootSortOrder = (maxRow?.sortOrder ?? 0) + 1;

		async function copyNode(
			src: DocRow,
			title: string,
			parentDocumentId: string | null,
			sortOrder: number
		): Promise<DocRow> {
			const copy = firstRowOrThrow(
				await tx
					.insert(documents)
					.values({
						title,
						content: src.content,
						text: src.text,
						emoji: src.emoji,
						// Every node in the copied subtree lives in the target collection,
						// keeping the invariant that children share their parent's collection.
						collectionId: targetCollectionId,
						parentDocumentId,
						teamId,
						createdById: actor.userId,
						sortOrder,
						fullWidth: src.fullWidth,
					})
					.returning(),
				'copyDocument'
			) as DocRow;

			// A3-H-20: a copied doc carries the source's links — maintain the
			// backlink index for it too (same tx, atomic with the insert).
			await updateDocumentLinks(
				tx,
				copy.id,
				teamId,
				copy.content ? JSON.stringify(copy.content) : null
			);

			if (input.includeChildren) {
				const children = (await tx
					.select()
					.from(documents)
					.where(
						and(
							eq(documents.parentDocumentId, src.id),
							eq(documents.teamId, teamId),
							isNull(documents.deletedAt)
						)
					)
					.orderBy(asc(documents.sortOrder), asc(documents.createdAt))) as DocRow[];
				for (const child of children) {
					await copyNode(child, child.title ?? 'Untitled', copy.id, child.sortOrder ?? 0);
				}
			}
			return copy;
		}

		return copyNode(source, rootTitle, targetParentId, rootSortOrder);
	});
}
