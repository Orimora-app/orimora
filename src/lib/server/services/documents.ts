import {
	eq,
	and,
	or,
	isNull,
	isNotNull,
	asc,
	desc,
	sql,
	gt,
	lt,
	count,
	inArray,
	ne,
} from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { firstRowOrThrow, type DbOrTx as Db } from '$lib/server/db';
import { documents, documentRevisions, collections, users } from '$lib/server/db/schema';
import { tiptapJsonToPlainText } from '$lib/utils/markdown';
import { logger } from '$lib/server/logger';
import {
	assertResourceAccess,
	AccessDeniedError,
	canAccessCollection,
	canReadDocument,
	resolveDocumentReadFilter,
	type ServiceActor,
	type ResourceSpec,
	type ReadAccessContext,
} from './access-control';
import type { Capability } from '$lib/server/policies/capabilities';
import { buildAllTagsPredicate, mergeTagFilters } from './tag-filter';
import {
	diffMarkdownToInlineParts,
	diffMarkdownToLines,
	type InlineDiffPart,
	type RevisionDiffLine,
	serializeRevisionSnapshotForDiff,
} from './revision-diff';
import { getTemplateForTeam, TEMPLATE_NOT_FOUND } from './templates';
import { updateDocumentLinks } from './backlinks';
import { getTeamPreferences, getMaxRevisions } from './teams';
import { teams } from '$lib/server/db/schema';

/** Minimum interval between auto-saved revisions per document (5 minutes). */
const REVISION_THROTTLE_MS = 5 * 60 * 1000;

/**
 * ADR 0003 § 7 helper — extra capability gate for **destructive** mutations
 * (delete, archive, restore, deleteRevision). Owners may always perform
 * destructive actions on their own resources; non-owners additionally need
 * the team-wide `_any`-capability so a member with `read_write` ACL on a
 * shared doc cannot also delete or archive it without explicit team trust.
 *
 * Throws `AccessDeniedError` (NO_CAPABILITY) when the actor is not the owner
 * and lacks the requested capability. System-admins bypass implicitly because
 * `assertResourceAccess` returns `isOwner: false` together with `permission:
 * 'admin'` for them — but we guard that here too via the explicit flag the
 * caller passes (matches the helper's `isSystemAdmin`-bypass semantics).
 */
function requireDestructiveCapability(
	actor: ServiceActor,
	isOwner: boolean,
	capability: Capability,
	resource: ResourceSpec
): void {
	if (actor.isSystemAdmin) return;
	if (isOwner) return;
	if (actor.capabilities.has(capability)) return;
	throw new AccessDeniedError('NO_CAPABILITY', resource, { capability });
}

export type DocumentPublishStatusFilter = 'published' | 'draft';

interface ActiveDocumentFilterOptions {
	collectionId?: string;
	parentDocumentId?: string | null;
	/** Exact title match, case-insensitive. Enables targeted existence lookups. */
	title?: string;
	publishStatus?: DocumentPublishStatusFilter;
	/** When false (e.g. `recent` lists), collection/parent filters are skipped. */
	applyCollectionFilters: boolean;
	/** Filter to documents carrying this tag (by name, case-insensitive). */
	tag?: string;
	/**
	 * Multi-tag AND filter: only documents carrying **all** of these tag names
	 * (case-insensitive). Merged with the singular `tag`, so both surfaces work.
	 */
	tags?: string[];
	/**
	 * When true, return soft-deleted (trashed) documents instead of active ones
	 * (`deleted_at IS NOT NULL`); the archived filter is dropped. The access
	 * predicate still applies, so restricted-collection trash is not leaked.
	 */
	deleted?: boolean;
	/**
	 * Restricted-collection-aware read filter (H-2). When provided, only
	 * documents the actor may read survive. Built by `resolveDocumentReadFilter`
	 * (null for system admins / unauthenticated internal callers → no filter).
	 */
	accessPredicate?: SQL;
}

function buildActiveDocumentsWhere(teamId: string, options: ActiveDocumentFilterOptions): SQL {
	const conditions: SQL[] = [eq(documents.teamId, teamId)];
	if (options.deleted) {
		conditions.push(isNotNull(documents.deletedAt));
	} else {
		conditions.push(isNull(documents.deletedAt), isNull(documents.archivedAt));
	}

	if (options.accessPredicate) {
		conditions.push(options.accessPredicate);
	}

	// Tag filter — one correlated EXISTS per tag (AND semantics across multiple),
	// keeping pagination/total correct and the access predicate intact (no IDOR
	// via a join). Shared with the search service via `buildAllTagsPredicate`.
	const tagPredicate = buildAllTagsPredicate(teamId, mergeTagFilters(options.tag, options.tags));
	if (tagPredicate) {
		conditions.push(tagPredicate);
	}

	if (options.applyCollectionFilters) {
		if (options.collectionId !== undefined) {
			conditions.push(eq(documents.collectionId, options.collectionId));
		}
		if (options.parentDocumentId === null) {
			conditions.push(isNull(documents.parentDocumentId));
		} else if (options.parentDocumentId !== undefined) {
			conditions.push(eq(documents.parentDocumentId, options.parentDocumentId));
		}
		if (options.title !== undefined) {
			conditions.push(sql`lower(${documents.title}) = lower(${options.title})`);
		}
	}

	if (options.publishStatus === 'published') {
		conditions.push(isNotNull(documents.publishedAt));
	} else if (options.publishStatus === 'draft') {
		conditions.push(isNull(documents.publishedAt));
	}

	return and(...conditions)!;
}

/**
 * Counts active documents matching the same filters as {@link listDocuments}
 * (without `recent` mode — use only for team-scoped / collection-scoped lists).
 *
 * Pass `access` to apply the same restricted-collection read filter as
 * {@link listDocuments} so the count matches the visible row set.
 */
export async function countDocuments(
	db: Db,
	teamId: string,
	options: {
		collectionId?: string;
		parentDocumentId?: string | null;
		title?: string;
		publishStatus?: DocumentPublishStatusFilter;
		tag?: string;
		tags?: string[];
		deleted?: boolean;
		access?: ReadAccessContext;
	} = {}
): Promise<number> {
	const where = buildActiveDocumentsWhere(teamId, {
		...options,
		accessPredicate: await resolveDocumentReadFilter(db, options.access),
		applyCollectionFilters: true,
	});
	const [row] = await db.select({ total: count() }).from(documents).where(where);
	return Number(row?.total ?? 0);
}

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
	lastModifiedById?: string;
}

/** Maximum documents loaded per team for the sidebar to protect against memory spikes. */
const SIDEBAR_DOCUMENT_LIMIT = 5_000;

/**
 * Minimal document shape used by the sidebar tree — excludes heavy JSONB content/text fields.
 * Use this instead of `listDocuments` in the layout loader to avoid loading N queries per collection.
 */
export type SidebarDocument = {
	id: string;
	title: string;
	emoji: string | null;
	collectionId: string | null;
	parentDocumentId: string | null;
	publishedAt: Date | null;
	sortOrder: number;
	createdAt: Date;
};

/**
 * Loads ALL active (non-deleted, non-archived) documents for a team in a single query,
 * selecting only the columns the sidebar needs (no content/text).
 *
 * Hard-capped at SIDEBAR_DOCUMENT_LIMIT rows. When the cap is hit, a server-side warning
 * is logged — that signals it is time to introduce lazy/paginated sidebar loading.
 */
export async function listSidebarDocuments(db: Db, teamId: string): Promise<SidebarDocument[]> {
	const rows = await db
		.select({
			id: documents.id,
			title: documents.title,
			emoji: documents.emoji,
			collectionId: documents.collectionId,
			parentDocumentId: documents.parentDocumentId,
			publishedAt: documents.publishedAt,
			sortOrder: documents.sortOrder,
			createdAt: documents.createdAt,
		})
		.from(documents)
		.where(
			and(
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt)
			)
		)
		.orderBy(asc(documents.collectionId), asc(documents.sortOrder), asc(documents.createdAt))
		.limit(SIDEBAR_DOCUMENT_LIMIT + 1);

	if (rows.length > SIDEBAR_DOCUMENT_LIMIT) {
		logger.warn('[sidebar] document cap reached — consider lazy sidebar loading', { teamId });
		return rows.slice(0, SIDEBAR_DOCUMENT_LIMIT);
	}

	return rows;
}

/**
 * Lists active (non-deleted, non-archived) documents.
 *
 * - `recent: true` — returns the most recently updated docs across all collections
 * - `updatedSince` — filters to documents with `updatedAt > updatedSince` (ISO string or Date);
 *   used by the Obsidian Selective-Pull (Stufe 2) to fetch only changed documents
 */
export async function listDocuments(
	db: Db,
	teamId: string,
	options: {
		collectionId?: string;
		parentDocumentId?: string | null;
		/** Exact title match, case-insensitive (targeted existence lookups). */
		title?: string;
		recent?: boolean;
		limit?: number;
		offset?: number;
		publishStatus?: DocumentPublishStatusFilter;
		/** Filter to documents carrying this tag (by name, case-insensitive). */
		tag?: string;
		/** Multi-tag AND filter: only documents carrying **all** of these tag names. */
		tags?: string[];
		/** When true, list soft-deleted (trashed) documents instead of active ones. */
		deleted?: boolean;
		/** ISO datetime string or Date — only return documents updated after this point. */
		updatedSince?: string | Date;
		/**
		 * Restricted-collection read filter (H-2). When set (and not a system
		 * admin), documents in restricted collections the actor lacks access to
		 * are excluded. Omit for internal callers that gate access separately
		 * (e.g. the MCP layer's per-tool `resolveDocumentAccess`).
		 */
		access?: ReadAccessContext;
	} = {}
) {
	const baseWhere = buildActiveDocumentsWhere(teamId, {
		collectionId: options.collectionId,
		parentDocumentId: options.parentDocumentId,
		title: options.title,
		publishStatus: options.publishStatus,
		tag: options.tag,
		tags: options.tags,
		deleted: options.deleted,
		accessPredicate: await resolveDocumentReadFilter(db, options.access),
		applyCollectionFilters: !options.recent,
	});

	const since =
		options.updatedSince instanceof Date
			? options.updatedSince
			: options.updatedSince
				? new Date(options.updatedSince)
				: null;

	const where =
		since && !isNaN(since.getTime())
			? and(baseWhere, gt(documents.updatedAt, since))!
			: baseWhere;

	const query = db.select().from(documents).where(where);

	if (options.recent || options.updatedSince) {
		return query.orderBy(desc(documents.updatedAt)).limit(options.limit ?? 20);
	}

	const ordered = query.orderBy(asc(documents.sortOrder), asc(documents.createdAt));
	if (options.limit !== undefined) {
		const limited = ordered.limit(options.limit);
		if (options.offset !== undefined) return limited.offset(options.offset);
		return limited;
	}
	return ordered;
}

/**
 * Cursor for `listDocumentsPaginated`. Encodes the deterministic sort
 * tuple `(sortOrder, id)`.
 *
 * Why NOT `(sortOrder, createdAt, id)` (the obvious 3-tuple):
 *   Postgres `timestamptz` stores microsecond precision, JS `Date`
 *   round-trips through milliseconds (`Date.toISOString()` drops the
 *   sub-millisecond component). A 3-tuple cursor including `createdAt`
 *   would compare DB-row (μs precision) against cursor (ms precision)
 *   and falsely return TRUE for `created_at > cursor.c` for the cursor
 *   row itself — duplicating the cursor row across page boundaries.
 *   Using `(sortOrder, id)` only sidesteps the precision class entirely:
 *   `id` is a UUID with lexicographic total order in Postgres.
 *
 * Why `id` is a sufficient tie-breaker:
 *   `sortOrder` is auto-incremented per `(team, collection, parent)`
 *   tuple by `createDocument`, so the only way two documents share a
 *   sortOrder is a race-condition write or a manual `renumberSiblings`
 *   collision — both rare. `id` (UUID v4) is guaranteed unique and
 *   gives a stable order even when sortOrder collides.
 *
 * Trade-off: if two documents do collide on `sortOrder`, the visual
 * order is now "UUID lexicographic" instead of "createdAt ascending".
 * Acceptable because (a) collisions are rare and (b) the pre-fix order
 * `ORDER BY sortOrder, createdAt` was already non-deterministic at the
 * row level (no UUID tie-break), so this is a strict improvement.
 */
export interface DocumentListCursor {
	/** `documents.sort_order` of the last row on the previous page. */
	s: number;
	/** UUID of the last row — primary tie-breaker within a sortOrder. */
	i: string;
}

/**
 * Cursor-paginated variant of `listDocuments` (F-03-013).
 *
 * Why a NEW function instead of overloading `listDocuments`:
 *   `listDocuments` has 5 internal callers (home, MCP server, MCP brain
 *   tools, document-service tests) that each pass their own combination
 *   of `recent`, `updatedSince`, `publishStatus`, `limit`, `offset`.
 *   Forcing them through a cursor flow would either break their call
 *   sites (no offset!) or require a parallel code path inside one
 *   monster function. A dedicated paginated function:
 *     - is a clean public API for the `documents.list` HTTP route
 *     - keeps the internal `listDocuments` overloads intact
 *     - has its own sort-tuple ordering (with `id` tie-breaker) which
 *       differs from `listDocuments`' two-key ordering — keeping them
 *       separate avoids accidentally changing internal ordering.
 *
 * Always orders by `(sortOrder ASC, id ASC)` — see the
 * `DocumentListCursor` JSDoc for the rationale behind dropping
 * `createdAt` from the sort tuple. The caller specifies a `limit`;
 * the implementation fetches `limit + 1` rows so the route layer can
 * detect "is there a next page" without a separate COUNT(*) query.
 *
 * The `cursor` argument is the DECODED `DocumentListCursor` (the route
 * layer is responsible for opaque-string decoding via the
 * `cursor-pagination` helper).
 */
export async function listDocumentsPaginated(
	db: Db,
	teamId: string,
	options: {
		collectionId?: string;
		parentDocumentId?: string | null;
		publishStatus?: DocumentPublishStatusFilter;
		/** Page size — caller is responsible for bounding via `MAX_LIMIT`. */
		limit: number;
		/** Decoded cursor from a prior page; absence means "first page". */
		cursor?: DocumentListCursor;
		/** Restricted-collection read filter (H-2). See {@link listDocuments}. */
		access?: ReadAccessContext;
	}
) {
	const baseWhere = buildActiveDocumentsWhere(teamId, {
		collectionId: options.collectionId,
		parentDocumentId: options.parentDocumentId,
		publishStatus: options.publishStatus,
		accessPredicate: await resolveDocumentReadFilter(db, options.access),
		applyCollectionFilters: true,
	});

	const where = options.cursor ? and(baseWhere, buildCursorWhere(options.cursor)) : baseWhere;

	// Fetch `limit + 1` so the route can detect "has next page" without
	// a second COUNT query. The +1 row is sliced off in the response builder.
	return db
		.select()
		.from(documents)
		.where(where)
		.orderBy(asc(documents.sortOrder), asc(documents.id))
		.limit(options.limit + 1);
}

/**
 * Builds the SQL `WHERE` fragment that resumes from a cursor:
 *   (sortOrder, id) > (cursor.s, cursor.i)
 *
 * Drizzle has no portable cross-DB row-tuple comparison, so this is
 * expanded as nested OR/AND. All values are bound parameters — no
 * `sql.raw`, no SQL-injection surface even though `s` / `i` originate
 * from a client-provided cursor (which is itself Zod-validated by the
 * route layer).
 */
function buildCursorWhere(cursor: DocumentListCursor): SQL {
	return or(
		gt(documents.sortOrder, cursor.s),
		and(eq(documents.sortOrder, cursor.s), gt(documents.id, cursor.i))
	)!;
}

/**
 * Lists soft-deleted documents for a team (trash view).
 */
export async function listDeletedDocuments(db: Db, teamId: string) {
	return db
		.select()
		.from(documents)
		.where(and(eq(documents.teamId, teamId), isNotNull(documents.deletedAt)))
		.orderBy(desc(documents.deletedAt));
}

/**
 * Lists archived documents (not in trash) for the archive view.
 */
export async function listArchivedDocuments(db: Db, teamId: string) {
	return db
		.select({
			id: documents.id,
			title: documents.title,
			emoji: documents.emoji,
			collectionId: documents.collectionId,
			collectionName: collections.name,
			archivedAt: documents.archivedAt,
			updatedAt: documents.updatedAt,
		})
		.from(documents)
		.leftJoin(collections, eq(documents.collectionId, collections.id))
		.where(
			and(
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt),
				isNotNull(documents.archivedAt)
			)
		)
		.orderBy(desc(documents.archivedAt));
}

/**
 * Finds a document by ID, scoped to a team. Returns null if not found.
 */
export async function findDocument(db: Db, id: string, teamId: string) {
	const [doc] = await db
		.select({
			id: documents.id,
			title: documents.title,
			emoji: documents.emoji,
			content: documents.content,
			text: documents.text,
			collectionId: documents.collectionId,
			parentDocumentId: documents.parentDocumentId,
			teamId: documents.teamId,
			createdById: documents.createdById,
			lastModifiedById: documents.lastModifiedById,
			lastModifiedByName: users.name,
			publishedAt: documents.publishedAt,
			archivedAt: documents.archivedAt,
			deletedAt: documents.deletedAt,
			revision: documents.revision,
			sortOrder: documents.sortOrder,
			fullWidth: documents.fullWidth,
			collaborativeId: documents.collaborativeId,
			createdAt: documents.createdAt,
			updatedAt: documents.updatedAt,
		})
		.from(documents)
		.leftJoin(users, eq(documents.lastModifiedById, users.id))
		.where(and(eq(documents.id, id), eq(documents.teamId, teamId)))
		.limit(1);
	return doc ?? null;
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
 * (no revision/snapshot/backlinks). The SINGLE writer of those columns: the
 * collab store mirror, the Body-Command Port and `saveDocumentContent` all route
 * here, so `documents.content` is a pure read-model projection that never
 * diverges through a second code path. Primitive params on purpose — keeps this
 * documents-domain writer free of any collaboration-layer type dependency.
 */
export async function persistContent(
	db: Db,
	id: string,
	content: object,
	text: string
): Promise<void> {
	await db
		.update(documents)
		.set({ content, text, updatedAt: new Date() })
		.where(and(eq(documents.id, id), isNull(documents.deletedAt)));
}

/** The document metadata a content update bumps. */
export interface ContentUpdateResult {
	id: string;
	updatedAt: Date;
	revision: number;
}

/**
 * Records the METADATA of a body change — bumps `revision`, snapshots the PREVIOUS
 * version (throttled), prunes excess revisions and rebuilds the backlink index —
 * all on the caller's `tx`. It does NOT write `content`/`text`: that is the
 * projection's job (`persistContent`), the single content writer. Callers run
 * `persistContent` first (so `content` is current for read-after-write), then this
 * for the metadata. `previous` is the row state read BEFORE the change; the
 * snapshot stores it as the prior revision. `content` is passed only to reindex
 * backlinks. Does NOT enforce access — callers assert that before invoking.
 */
export async function recordContentUpdate(
	tx: Db,
	actor: ServiceActor,
	id: string,
	content: object,
	previous: { title: string; content: unknown; revision: number }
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

	// Create revision snapshot at most once per throttle interval
	const throttleCutoff = new Date(Date.now() - REVISION_THROTTLE_MS);
	const [recentRevision] = await tx
		.select({ id: documentRevisions.id })
		.from(documentRevisions)
		.where(
			and(
				eq(documentRevisions.documentId, id),
				gt(documentRevisions.createdAt, throttleCutoff)
			)
		)
		.limit(1);

	if (!recentRevision) {
		await tx.insert(documentRevisions).values({
			documentId: id,
			teamId: actor.teamId,
			title: previous.title,
			content: previous.content as object,
			revision: previous.revision,
			createdById: actor.userId,
		});

		await pruneExcessRevisions(tx, id, actor.teamId);
	}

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
			title: documents.title,
			content: documents.content,
			revision: documents.revision,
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

	// M-4: the content bump, the revision snapshot and the prune are one logical
	// unit — wrap them in a transaction so the `revision` counter can never
	// advance without its corresponding history row (which would leave silent,
	// permanent gaps in the revision timeline). `db.transaction` degrades to a
	// SAVEPOINT when `db` is already a transaction.
	return db.transaction(async (tx) => {
		// Content via the projection writer (single owner), metadata via
		// recordContentUpdate — both on one tx so revision can't advance without
		// its content + history row (M-4).
		await persistContent(tx, id, content, text);
		const updated = await recordContentUpdate(tx, actor, id, content, {
			title: currentDoc.title,
			content: currentDoc.content,
			revision: currentDoc.revision,
		});
		if (!updated) return null;
		return { ...updated, contentChanged };
	});
}

/**
 * Records the metadata for a collaborative (Yjs `store`) body change, attributed
 * to `userId` — the last writer (`store` payload `lastContext.user.id`). The
 * caller (the collab store hook, Stage 3.2) invokes this ONLY when a writer
 * context is present; server-/Port-triggered stores attribute their metadata via
 * the Body-Command Port instead, so there is no double write and no need to
 * attribute to a null user here.
 *
 * Builds a minimal actor for that user — `recordContentUpdate` needs only
 * `userId` + `teamId` and runs no capability check (the write was already
 * authorized at the collab socket). `previous` is captured BEFORE the projection
 * overwrites `documents.content`; `content` is the just-persisted body (for the
 * backlink reindex). Additive in Stage 3.1 — not yet wired into the store hook.
 */
export async function recordCollabBodyMetadata(
	db: Db,
	params: {
		documentId: string;
		teamId: string;
		userId: string;
		content: object;
		previous: { title: string; content: unknown; revision: number };
	}
): Promise<ContentUpdateResult | null> {
	const actor: ServiceActor = {
		userId: params.userId,
		teamId: params.teamId,
		isSystemAdmin: false,
		capabilities: new Set(),
	};
	return db.transaction((tx) =>
		recordContentUpdate(tx, actor, params.documentId, params.content, params.previous)
	);
}

/**
 * Removes oldest revisions that exceed the team's maxRevisionsPerDocument limit.
 * Keeps the N most recent revisions, deletes the rest.
 */
async function pruneExcessRevisions(db: Db, documentId: string, teamId: string): Promise<void> {
	const [teamRow] = await db
		.select({ preferences: teams.preferences })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);

	const prefs = getTeamPreferences(teamRow?.preferences);
	const maxRevisions = getMaxRevisions(prefs);

	const totalResult = await db
		.select({ cnt: count() })
		.from(documentRevisions)
		.where(eq(documentRevisions.documentId, documentId));
	const total = Number(totalResult[0]?.cnt ?? 0);

	if (total <= maxRevisions) return;

	const keepCutoff = await db
		.select({ createdAt: documentRevisions.createdAt })
		.from(documentRevisions)
		.where(eq(documentRevisions.documentId, documentId))
		.orderBy(desc(documentRevisions.createdAt))
		.limit(1)
		.offset(maxRevisions - 1);

	const cutoffRow = keepCutoff[0];
	if (!cutoffRow) return;

	await db
		.delete(documentRevisions)
		.where(
			and(
				eq(documentRevisions.documentId, documentId),
				lt(documentRevisions.createdAt, cutoffRow.createdAt)
			)
		);
}

/**
 * Deletes a single revision snapshot. The current (newest) revision is protected
 * from deletion to preserve document history continuity.
 * Returns true if deleted, false if not found or not allowed.
 */
/**
 * ADR 0003 § 7 — write-level access on the parent document + the destructive
 * `document.delete_any` capability for non-owners. Purging revisions is
 * destructive history loss; we treat it under the same authority as deletion.
 * Closes F-03-024 (revision delete had only `requireAuth`).
 */
export async function deleteRevision(
	db: Db,
	actor: ServiceActor,
	revisionRowId: string,
	documentId: string
): Promise<boolean> {
	const access = await assertResourceAccess(
		db,
		actor,
		{ kind: 'document', id: documentId },
		'write',
		{ capability: 'document.create' }
	);
	requireDestructiveCapability(actor, access.isOwner, 'document.delete_any', {
		kind: 'document',
		id: documentId,
	});

	const [newest] = await db
		.select({ id: documentRevisions.id })
		.from(documentRevisions)
		.where(
			and(
				eq(documentRevisions.documentId, documentId),
				eq(documentRevisions.teamId, actor.teamId)
			)
		)
		.orderBy(desc(documentRevisions.createdAt))
		.limit(1);

	if (newest?.id === revisionRowId) return false;

	const [deleted] = await db
		.delete(documentRevisions)
		.where(
			and(
				eq(documentRevisions.id, revisionRowId),
				eq(documentRevisions.documentId, documentId),
				eq(documentRevisions.teamId, actor.teamId)
			)
		)
		.returning({ id: documentRevisions.id });

	return Boolean(deleted);
}

/**
 * Lists revision history for a document, newest first.
 * Joins users to resolve the editor name.
 */
export async function listRevisions(db: Db, documentId: string, teamId: string) {
	return db
		.select({
			id: documentRevisions.id,
			revision: documentRevisions.revision,
			title: documentRevisions.title,
			createdById: documentRevisions.createdById,
			authorName: users.name,
			createdAt: documentRevisions.createdAt,
		})
		.from(documentRevisions)
		.leftJoin(users, eq(documentRevisions.createdById, users.id))
		.where(
			and(eq(documentRevisions.documentId, documentId), eq(documentRevisions.teamId, teamId))
		)
		.orderBy(desc(documentRevisions.createdAt));
}

/**
 * Updates only the document title.
 *
 * ADR 0003 — Strang 1 Phase 2 (Pilot): performs a defense-in-depth
 * `assertResourceAccess` pre-check before mutating. The route layer's
 * capability check is preserved as fast-fail UX, but this guard is the
 * binding gate: it enforces team isolation, owner bypass and the per-resource
 * ACL. Throws `AccessDeniedError` (NO_PERMISSION / NOT_FOUND) — callers must
 * map via `mapAccessDeniedError` from `api-helpers`.
 *
 * Returns `null` if the document exists but is soft-deleted (trashed). The
 * pre-check still passes for trashed docs because owners/admins must be able
 * to inspect their state — but mutating a trashed doc is a no-op (not an
 * authorisation problem). Callers should treat `null` as 404.
 *
 * Closes (with full Phase 2 rollout): F-03-001 (cookie-route bypass),
 * F-04-003 (v1-API bypass).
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
 * Returns the IDs of all *active* descendants of `rootId` (excluding `rootId`
 * itself). Uses a recursive CTE bounded at depth 500 to defend against any
 * pre-existing cycle in the data.
 *
 * Active = not soft-deleted. Already-trashed branches are skipped: if the user
 * trashed a child manually before trashing the parent, we don't drag the child
 * back into the loop (it stays where it is in the trash with its original
 * deletedAt timestamp).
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
 * Soft-deletes a document and *all of its active descendants* in a single
 * transaction.
 *
 * Why cascade?  Without it, child documents become orphaned — their
 * `parentDocumentId` still points at a row in the trash, so they vanish
 * from every listDocuments() query (those filter `deleted_at IS NULL` on
 * the children, but the broken parent reference still leaves them in a
 * weird "stranded under a tombstone" state). The user reported children
 * silently surviving when the parent was trashed.
 *
 * Returns the trashed root row plus the count of additional descendants
 * trashed alongside it, so the API/UI can show "Document + N children
 * moved to trash".
 *
 * If the root document is already trashed (or doesn't exist), returns null.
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

export interface MoveDocumentInput {
	/** `undefined` keeps/inherits (a provided parent's collection wins); `null` = no collection. */
	collectionId?: string | null;
	/** `undefined` keeps the current parent; `null` = top-level. */
	parentDocumentId?: string | null;
}

/**
 * Lists direct children (one level deep) of a document for the nested-documents panel.
 * Returns minimal columns — no heavy content/text JSONB.
 */
export async function listChildDocuments(
	db: Db,
	parentId: string,
	teamId: string,
	access?: ReadAccessContext
) {
	// A3-H-12: filter restricted-collection children the actor cannot read.
	const accessFilter = await resolveDocumentReadFilter(db, access);
	return db
		.select({
			id: documents.id,
			title: documents.title,
			emoji: documents.emoji,
			text: documents.text,
			updatedAt: documents.updatedAt,
			publishedAt: documents.publishedAt,
		})
		.from(documents)
		.where(
			and(
				eq(documents.parentDocumentId, parentId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt),
				accessFilter
			)
		)
		.orderBy(asc(documents.sortOrder), asc(documents.createdAt));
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
 * Re-numbers all siblings of a document level so sortOrder values are evenly
 * spaced at multiples of 1000.  Called automatically when the midpoint gap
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
 * Returns `true` when `ancestorId` is an ancestor of `descendantId` using a
 * recursive CTE.  Used for cycle-prevention before "into" drops.
 *
 * Safety: UNION (not UNION ALL) prevents infinite loops if a cycle already
 * exists in the database.  The depth is additionally capped at 500 via a
 * counter column so a pre-existing cycle never causes a runaway query.
 */
async function isAncestor(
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

/** Minimum float gap before sibling re-numbering is triggered. */
const REINDEX_THRESHOLD = 1;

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
 */
export async function reorderDocument(
	db: Db,
	id: string,
	teamId: string,
	targetId: string,
	position: 'before' | 'after' | 'into'
): Promise<{ id: string; sortOrder: number } | null> {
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

/**
 * Permanently deletes a document. Irreversible.
 */
export async function permanentlyDeleteDocument(db: Db, id: string, teamId: string) {
	const [deleted] = await db
		.delete(documents)
		.where(and(eq(documents.id, id), eq(documents.teamId, teamId)))
		.returning({ id: documents.id });
	return deleted ?? null;
}

/**
 * Permanently deletes ALL soft-deleted documents for a team.
 * Returns the number of documents removed.
 */
export async function emptyTrash(db: Db, teamId: string): Promise<number> {
	const deleted = await db
		.delete(documents)
		.where(and(eq(documents.teamId, teamId), isNotNull(documents.deletedAt)))
		.returning({ id: documents.id });
	return deleted.length;
}

/**
 * Permanently deletes documents that have been in the trash for more than `olderThanDays` days.
 * Intended for scheduled cleanup jobs. Returns the number of documents removed.
 */
export async function purgeExpiredTrash(db: Db, olderThanDays = 30): Promise<number> {
	const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
	const deleted = await db
		.delete(documents)
		.where(and(isNotNull(documents.deletedAt), lt(documents.deletedAt, cutoff)))
		.returning({ id: documents.id });
	return deleted.length;
}

export interface BreadcrumbItem {
	id: string;
	title: string;
	type: 'collection' | 'document';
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
	const MAX_DEPTH = 10;
	const crumbs: BreadcrumbItem[] = [];

	let currentId: string | null = documentId;
	let depth = 0;
	let collectionId: string | null = null;

	while (currentId && depth < MAX_DEPTH) {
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
		// A3-M-17: suppress the collection crumb when the actor cannot access it.
		const collectionVisible = access
			? await canAccessCollection(db, access, collectionId)
			: true;
		if (collectionVisible) {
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

			if (col) {
				crumbs.unshift({ id: col.id, title: col.name, type: 'collection' });
			}
		}
	}

	return crumbs;
}

export interface RevisionDiffMeta {
	id: string;
	revision: number;
	title: string | null;
	createdAt: Date;
	authorName: string | null;
}

export type RevisionDiffView = 'lines' | 'inline';

/**
 * Builds a line or inline word diff between two stored revision snapshots (same document + team).
 */
export async function getDocumentRevisionDiff(
	db: Db,
	documentId: string,
	teamId: string,
	fromRevisionId: string,
	toRevisionId: string,
	view: RevisionDiffView = 'lines'
): Promise<
	| { lines: RevisionDiffLine[]; from: RevisionDiffMeta; to: RevisionDiffMeta }
	| {
			parts: InlineDiffPart[];
			from: RevisionDiffMeta;
			to: RevisionDiffMeta;
			/** Serialized snapshot (title + markdown/plain) for “before” column. */
			fromMarkdown: string;
			/** Serialized snapshot for “after” / current column. */
			toMarkdown: string;
	  }
	| null
> {
	const rows = await db
		.select({
			id: documentRevisions.id,
			revision: documentRevisions.revision,
			title: documentRevisions.title,
			content: documentRevisions.content,
			createdAt: documentRevisions.createdAt,
			authorName: users.name,
		})
		.from(documentRevisions)
		.leftJoin(users, eq(documentRevisions.createdById, users.id))
		.where(
			and(
				eq(documentRevisions.documentId, documentId),
				eq(documentRevisions.teamId, teamId),
				inArray(documentRevisions.id, [fromRevisionId, toRevisionId])
			)
		);

	if (rows.length !== 2) return null;

	const fromRow = rows.find((r) => r.id === fromRevisionId);
	const toRow = rows.find((r) => r.id === toRevisionId);
	if (!fromRow || !toRow) return null;

	const toMeta = (r: (typeof rows)[number]): RevisionDiffMeta => ({
		id: r.id,
		revision: r.revision,
		title: r.title,
		createdAt: r.createdAt,
		authorName: r.authorName ?? null,
	});

	const fromContent = fromRow.content as object | null;
	const toContent = toRow.content as object | null;

	const fromMd = serializeRevisionSnapshotForDiff(fromRow.title, fromContent);
	const toMd = serializeRevisionSnapshotForDiff(toRow.title, toContent);

	if (view === 'inline') {
		const parts = diffMarkdownToInlineParts(fromMd, toMd);
		return {
			parts,
			from: toMeta(fromRow),
			to: toMeta(toRow),
			fromMarkdown: fromMd,
			toMarkdown: toMd,
		};
	}

	const lines = diffMarkdownToLines(fromMd, toMd);
	return { lines, from: toMeta(fromRow), to: toMeta(toRow) };
}

/**
 * Restores live document content (and title) from a historical revision row.
 */
export async function restoreDocumentFromRevision(
	db: Db,
	documentId: string,
	revisionRowId: string,
	teamId: string,
	actorUserId: string
) {
	const [rev] = await db
		.select()
		.from(documentRevisions)
		.where(
			and(
				eq(documentRevisions.id, revisionRowId),
				eq(documentRevisions.documentId, documentId),
				eq(documentRevisions.teamId, teamId)
			)
		)
		.limit(1);

	if (!rev) return null;

	const [doc] = await db
		.select({ id: documents.id, title: documents.title })
		.from(documents)
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);

	if (!doc) return null;

	const content = (rev.content ?? {}) as object;
	const text = tiptapJsonToPlainText(content);

	const [updated] = await db
		.update(documents)
		.set({
			title: rev.title ?? doc.title,
			content,
			text,
			lastModifiedById: actorUserId,
			revision: sql`${documents.revision} + 1`,
			updatedAt: new Date(),
		})
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		)
		.returning({
			id: documents.id,
			revision: documents.revision,
			updatedAt: documents.updatedAt,
		});

	return updated ?? null;
}
