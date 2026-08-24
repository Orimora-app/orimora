import { eq, and, isNull, isNotNull, desc, sql, count, inArray } from 'drizzle-orm';
import { firstRowOrThrow, type DbOrTx as Db } from '$lib/server/db';
import { documents, collections } from '$lib/server/db/schema';
import { tiptapJsonToPlainText } from '$lib/utils/markdown';
import {
	assertResourceAccess,
	requireDestructiveCapability,
	type ServiceActor,
} from './access-control';
import { getTemplateForTeam, TEMPLATE_NOT_FOUND } from './templates';
import { updateDocumentLinks } from './backlinks';
import { recordHistoryImageRefs } from './attachment-gc';
import { assertCollectionWritableFor } from './collection-write-guard';
// Tree primitives live in document-tree.ts; only bridge: listActiveDescendantIds.
import { listActiveDescendantIds } from './document-tree';

export interface CreateDocumentInput {
	title?: string;
	content?: Record<string, unknown>;
	text?: string;
	collectionId?: string | null;
	parentDocumentId?: string | null;
	teamId: string;
	createdById: string;
	/** When set, title/body/collection/emoji default from template; explicit input wins. */
	templateId?: string;
	emoji?: string | null;
}

export interface UpdateDocumentInput {
	title?: string;
	/** `null` clears the stored emoji. */
	emoji?: string | null;
	content?: object;
	text?: string;
	fullWidth?: boolean;
	publishedAt?: Date | null;
	// `lastModifiedById` is NOT caller-settable (D-2): updateDocument stamps it from
	// the authenticated actor so the modifier identity cannot be spoofed.
}

/**
 * Creates a new document. New documents start as unpublished drafts.
 */
export async function createDocument(db: Db, input: CreateDocumentInput) {
	let title = input.title ?? 'Untitled';
	let content: Record<string, unknown> | null | undefined =
		input.content !== undefined ? input.content : undefined;
	let text: string | null | undefined = input.text !== undefined ? input.text : undefined;
	let collectionId: string | null | undefined = input.collectionId;
	let emoji: string | null | undefined = input.emoji;

	if (input.templateId) {
		const template = await getTemplateForTeam(db, input.templateId, input.teamId);
		if (!template) {
			throw new Error(TEMPLATE_NOT_FOUND);
		}

		let templateDefaultCollection: string | null = template.defaultCollectionId;
		if (templateDefaultCollection) {
			const [c] = await db
				.select({ id: collections.id })
				.from(collections)
				.where(
					and(
						eq(collections.id, templateDefaultCollection),
						eq(collections.teamId, input.teamId),
						isNull(collections.deletedAt)
					)
				)
				.limit(1);
			if (!c) templateDefaultCollection = null;
		}

		const explicitTitle = input.title?.trim();
		title =
			explicitTitle !== undefined && explicitTitle !== '' ? explicitTitle : template.title;
		const templateContent = template.content as Record<string, unknown>;
		content = input.content !== undefined ? input.content : templateContent;
		const bodyForText = (content ?? templateContent) as object;
		text =
			input.text !== undefined
				? input.text
				: tiptapJsonToPlainText(bodyForText) || template.text || '';

		if (input.collectionId !== undefined) {
			collectionId = input.collectionId;
		} else {
			collectionId = templateDefaultCollection ?? undefined;
		}

		if (input.emoji === undefined) {
			emoji = template.emoji ?? undefined;
		}
	}

	const resolvedContent = content ?? null;
	const resolvedText =
		text ?? (resolvedContent ? tiptapJsonToPlainText(resolvedContent as object) : null) ?? null;

	const effectiveCollectionId = collectionId === undefined ? null : collectionId;
	const effectiveParentId = input.parentDocumentId === undefined ? null : input.parentDocumentId;

	// OC-6 (A7): the caller-chosen target collection must be writable by the
	// creator — previously ANY collection UUID was accepted (incl. restricted
	// and cross-team ones). Fail-closed; see collection-write-guard.ts.
	if (effectiveCollectionId) {
		await assertCollectionWritableFor(
			db,
			input.createdById,
			input.teamId,
			effectiveCollectionId
		);
	}

	const maxSortResult = await db
		.select({ sortOrder: documents.sortOrder })
		.from(documents)
		.where(
			and(
				eq(documents.teamId, input.teamId),
				effectiveCollectionId
					? eq(documents.collectionId, effectiveCollectionId)
					: isNull(documents.collectionId),
				effectiveParentId
					? eq(documents.parentDocumentId, effectiveParentId)
					: isNull(documents.parentDocumentId),
				isNull(documents.deletedAt)
			)
		)
		.orderBy(desc(documents.sortOrder))
		.limit(1);

	const nextSortOrder = (maxSortResult[0]?.sortOrder ?? 0) + 1;

	// Assign a team-scoped human-readable collaborative ID (DOC-N)
	const [countResult] = await db
		.select({ total: count() })
		.from(documents)
		.where(eq(documents.teamId, input.teamId));
	const collaborativeId = `DOC-${Number(countResult?.total ?? 0) + 1}`;

	const doc = firstRowOrThrow(
		await db
			.insert(documents)
			.values({
				title,
				emoji: emoji ?? null,
				content: resolvedContent,
				text: resolvedText,
				collectionId: effectiveCollectionId,
				parentDocumentId: effectiveParentId,
				teamId: input.teamId,
				createdById: input.createdById,
				sortOrder: nextSortOrder,
				collaborativeId,
			})
			.returning(),
		'createDocument'
	);

	// A3-H-20: maintain the backlink/wikilink index INSIDE the service so EVERY
	// write surface (cookie route, v1 API, MCP) inherits it — previously only the
	// update routes called updateDocumentLinks, so docs created with links (incl.
	// all MCP writes) had silently incomplete backlinks. Runs on the same `db`
	// handle, so it is atomic with the insert when the caller passes a tx.
	await updateDocumentLinks(
		db,
		doc.id,
		input.teamId,
		resolvedContent ? JSON.stringify(resolvedContent) : null
	);

	return doc;
}

/**
 * Updates document settings (fullWidth, publishedAt, …) and increments the
 * revision counter. ADR 0003 § 7 — Service is the single authoritative
 * permission gate (capability + ACL + owner-bypass via `assertResourceAccess`).
 *
 * Use the dedicated `togglePublish` for publish toggles when you want the
 * "if-published-then-unpublish" semantics; `updateDocument` accepts an explicit
 * `publishedAt` and is the right call for the v1 PATCH `published` boolean
 * (which sends `Date | null` directly).
 */
export async function updateDocument(
	db: Db,
	actor: ServiceActor,
	id: string,
	input: UpdateDocumentInput
) {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});

	const [updated] = await db
		.update(documents)
		.set({
			...input,
			// Server-derived modifier identity (D-2) — never from caller input.
			lastModifiedById: actor.userId,
			revision: sql`${documents.revision} + 1`,
			updatedAt: new Date(),
		})
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.returning();
	return updated ?? null;
}

/**
 * Updates document content and conditionally creates a revision snapshot.
 * A new revision is created at most once per REVISION_THROTTLE_MS interval.
 *
 * ADR 0003 § 7 — capability + ACL + owner-bypass enforced inside the service
 * via `assertResourceAccess`. `lastModifiedById` is taken from the actor (no
 * ambient state) so the route layer can no longer pass a different identity.
 * Closes F-03-001 (cookie route bypass) and F-04-003 (v1 API bypass).
 */
/**
 * Deterministic JSON serialisation with recursively sorted object keys — so two
 * structurally-equal ProseMirror documents compare equal regardless of key order
 * (jsonb returns sorted keys; the client object keeps insertion order). Used by
 * the N-3 content-equality gate in {@link saveDocumentContent}.
 */
function stableStringify(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
	if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
	const obj = value as Record<string, unknown>;
	const body = Object.keys(obj)
		.sort()
		.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
		.join(',');
	return `{${body}}`;
}

/**
 * Writes the projected body into `documents.content`/`text` — and nothing else
 * (no revision/snapshot/backlinks). The SINGLE writer of those columns (collab
 * store mirror, Body-Command Port, `saveDocumentContent` all route here), so
 * the projection never diverges through a second code path. Primitive params
 * keep this writer free of collaboration-layer type dependencies.
 */
export async function persistContent(
	db: Db,
	id: string,
	content: object,
	text: string
): Promise<void> {
	await db
		.update(documents)
		.set({
			content,
			text,
			updatedAt: new Date(),
			// MCP-C: the one counter every body write increments — including the
			// collab mirror, which deliberately leaves `revision` alone. External
			// writers use it as an optimistic-locking token.
			bodyVersion: sql`${documents.bodyVersion} + 1`,
		})
		.where(and(eq(documents.id, id), isNull(documents.deletedAt)));
	// TD-3: capture image srcs into the history-refs index (the GC keeps them
	// alive for point-in-time restores). Here, at the single content writer, the
	// index stays complete across all three write paths; runs on the caller's tx.
	await recordHistoryImageRefs(db, id, content);
}

/** The document metadata a content update bumps. */
export interface ContentUpdateResult {
	id: string;
	updatedAt: Date;
	revision: number;
}

/**
 * Records the METADATA of a body change — bumps the `revision` counter, stamps
 * `lastModifiedById`/`updatedAt` and rebuilds the backlink index — all on the
 * caller's `tx`. It does NOT write `content`/`text`: that is the projection's job
 * (`persistContent`, the single content writer). Callers run `persistContent`
 * first (so `content` is current for read-after-write), then this for the
 * metadata. `content` is passed only to reindex backlinks. Does NOT enforce
 * access — callers assert that before invoking.
 *
 * Point-in-time history is owned by the collaborative append-log
 * (`document-history.ts` / `document_updates`), captured at the collab store hook
 * and the Body-Command Port — this function no longer snapshots a revision.
 */
export async function recordContentUpdate(
	tx: Db,
	actor: ServiceActor,
	id: string,
	content: object
): Promise<ContentUpdateResult | null> {
	const [updated] = await tx
		.update(documents)
		.set({
			lastModifiedById: actor.userId,
			revision: sql`${documents.revision} + 1`,
			updatedAt: new Date(),
		})
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.returning({
			id: documents.id,
			updatedAt: documents.updatedAt,
			revision: documents.revision,
		});

	if (!updated) return null;

	// A3-H-20: keep the backlink/wikilink index in sync on the SAME tx as the
	// content bump — atomic, and inherited by every caller (cookie route, v1
	// API, MCP) instead of being duplicated per route.
	await updateDocumentLinks(tx, id, actor.teamId, JSON.stringify(content));

	return updated;
}

export async function saveDocumentContent(
	db: Db,
	actor: ServiceActor,
	id: string,
	content: object,
	text: string
) {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});

	const [currentDoc] = await db
		.select({
			id: documents.id,
			content: documents.content,
		})
		.from(documents)
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);

	if (!currentDoc) return null;

	// N-3: equality gate. The editor autosaves on a 1s debounce, so a large share of
	// saves carry identical content (open/close, cursor moves, focus churn). We
	// surface `contentChanged` so the caller can skip the reader fan-out for a no-op
	// save. Uses a KEY-STABLE serialise: `currentDoc.content` comes back from jsonb
	// with sorted keys, the incoming object keeps insertion order, so a plain
	// JSON.stringify would mis-report identical content as changed.
	const contentChanged = stableStringify(currentDoc.content) !== stableStringify(content);

	// Content bump + backlink reindex are one logical unit — wrap them in a
	// transaction so they commit together. `db.transaction` degrades to a
	// SAVEPOINT when `db` is already a transaction.
	return db.transaction(async (tx) => {
		// Content via the projection writer (single owner), metadata via
		// recordContentUpdate — both on one tx.
		await persistContent(tx, id, content, text);
		const updated = await recordContentUpdate(tx, actor, id, content);
		if (!updated) return null;
		return { ...updated, contentChanged };
	});
}

/**
 * Updates only the document title.
 *
 * ADR 0003 Strang 1 Phase 2: defense-in-depth `assertResourceAccess` pre-check
 * before mutating (team isolation, owner bypass, per-resource ACL — the
 * binding gate; the route's capability check remains fast-fail UX). Throws
 * `AccessDeniedError`; callers map via `mapAccessDeniedError`. Returns `null`
 * for a trashed doc (mutation is a no-op, not an authz problem — treat as
 * 404). Closes F-03-001 (cookie-route bypass), F-04-003 (v1-API bypass).
 */
/**
 * Renames a document. ADR 0003 / Strang 1 Phase 2 — `assertResourceAccess` is
 * the **single authoritative** permission check (capability + ACL + owner-bypass
 * in one call). Routes that still hold a `requireCapabilityUser` are kept as
 * Defense-in-Depth fast-fail during the migration window (see ADR 0003 § 7).
 *
 * `capability: 'document.create'` is the proxy capability for "may write
 * document content". ADR 0004 will introduce a dedicated `document.update`
 * capability — until then this stays consistent with the existing route check.
 */
export async function renameDocument(db: Db, actor: ServiceActor, id: string, title: string) {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});

	const [updated] = await db
		.update(documents)
		.set({ title, lastModifiedById: actor.userId, updatedAt: new Date() })
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.returning({ id: documents.id, title: documents.title });
	return updated ?? null;
}

/**
 * Soft-deletes a document and *all of its active descendants* in one
 * transaction. Why cascade: without it children end up stranded under a
 * tombstone parent — `parentDocumentId` points at a trashed row, so they
 * vanish from every listDocuments() query (users saw children silently
 * surviving a trashed parent). Returns the trashed root plus the count of
 * descendants ("Document + N children moved to trash"); `null` if the root
 * is already trashed or missing.
 */
/**
 * Soft-deletes a document and all of its active descendants. ADR 0003 § 7 —
 * write-level access enforced + `document.delete_any` capability required for
 * non-owners (members with `read_write` ACL on a doc may edit it but not
 * trash it without team-wide trust). Closes F-03-002 / F-03-024 (mutating
 * routes that previously had only `document.create` as their cap-gate).
 */
export async function deleteDocument(db: Db, actor: ServiceActor, id: string) {
	const access = await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});
	requireDestructiveCapability(actor, access.isOwner, 'document.delete_any', {
		kind: 'document',
		id,
	});

	return db.transaction(async (tx) => {
		const descendantIds = await listActiveDescendantIds(tx, id, actor.teamId);

		const now = new Date();
		const [deleted] = await tx
			.update(documents)
			.set({ deletedAt: now, updatedAt: now })
			.where(
				and(
					eq(documents.id, id),
					eq(documents.teamId, actor.teamId),
					isNull(documents.deletedAt)
				)
			)
			.returning({ id: documents.id, title: documents.title });

		if (!deleted) return null;

		if (descendantIds.length > 0) {
			await tx
				.update(documents)
				.set({ deletedAt: now, updatedAt: now })
				.where(
					and(
						eq(documents.teamId, actor.teamId),
						isNull(documents.deletedAt),
						inArray(documents.id, descendantIds)
					)
				);
		}

		return { ...deleted, descendantCount: descendantIds.length };
	});
}

/**
 * Restores a soft-deleted document from trash. ADR 0003 § 7 — write-level
 * access enforced + `document.delete_any` capability required for non-owners
 * (restore is the inverse of delete and must require the same authority,
 * otherwise a member with read_write ACL on a trashed doc could "rescue"
 * sensitive content the owner intentionally deleted). Closes F-03-024.
 *
 * Note: `assertResourceAccess` does NOT filter by `deletedAt`, so trashed
 * targets pass the existence check — exactly what restore needs. The narrow
 * UPDATE below still requires `deletedAt IS NOT NULL` so a duplicate restore
 * call returns null instead of writing a no-op row.
 */
export async function restoreDocument(db: Db, actor: ServiceActor, id: string) {
	const access = await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});
	requireDestructiveCapability(actor, access.isOwner, 'document.delete_any', {
		kind: 'document',
		id,
	});

	const [restored] = await db
		.update(documents)
		.set({ deletedAt: null, updatedAt: new Date() })
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNotNull(documents.deletedAt)
			)
		)
		.returning();
	return restored ?? null;
}

/**
 * Archives a document (removes from main view, restorable). ADR 0003 § 7 —
 * write-level access enforced + `document.archive_any` capability required for
 * non-owners (owners may always archive their own docs). Closes F-03-024.
 */
export async function archiveDocument(db: Db, actor: ServiceActor, id: string) {
	const access = await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});
	requireDestructiveCapability(actor, access.isOwner, 'document.archive_any', {
		kind: 'document',
		id,
	});

	const [archived] = await db
		.update(documents)
		.set({ archivedAt: new Date(), updatedAt: new Date() })
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt)
			)
		)
		.returning({ id: documents.id });
	return archived ?? null;
}

/**
 * Unarchives a document. ADR 0003 § 7 — same gate as `archiveDocument` so the
 * inverse action requires the same authority. Closes F-03-024.
 */
export async function unarchiveDocument(db: Db, actor: ServiceActor, id: string) {
	const access = await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});
	requireDestructiveCapability(actor, access.isOwner, 'document.archive_any', {
		kind: 'document',
		id,
	});

	const [unarchived] = await db
		.update(documents)
		.set({ archivedAt: null, updatedAt: new Date() })
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNotNull(documents.archivedAt)
			)
		)
		.returning({ id: documents.id });
	return unarchived ?? null;
}

/**
 * Toggles published state. Publishes with current timestamp, unpublishes by
 * clearing it. ADR 0003 § 7 — write-level access enforced. Publishing is a
 * regular write (no `_any` cap), since per-doc ACL governs who may publish a
 * shared doc. Closes F-03-024.
 */
export async function togglePublish(db: Db, actor: ServiceActor, id: string) {
	await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
		capability: 'document.create',
	});

	const [doc] = await db
		.select({ publishedAt: documents.publishedAt })
		.from(documents)
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	if (!doc) return null;

	const newPublishedAt = doc.publishedAt ? null : new Date();
	const [updated] = await db
		.update(documents)
		.set({ publishedAt: newPublishedAt, updatedAt: new Date() })
		.where(
			and(
				eq(documents.id, id),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.returning({ id: documents.id, publishedAt: documents.publishedAt });
	return updated ?? null;
}
