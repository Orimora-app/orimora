/**
 * Document read/query layer — extracted from documents.ts (analysis §6, step 2).
 * The single place that READS documents: list (flat + keyset-paginated + sidebar
 * tree + direct children), trash/archive views, count, single-document lookup, and
 * the shared WHERE / keyset builders.
 *
 * Authorization model: every list/count path runs the restricted-collection read
 * predicate (`resolveDocumentReadFilter`) so members never see documents they may
 * not read. `findDocument` is the ONE exception — a deliberate team-only lookup
 * with no per-resource ACL and no soft-delete filter (it must return trashed rows
 * for restore); callers are responsible for authorizing the specific document (see
 * its doc comment).
 *
 * Pure reads. Leaf module: routes/services depend on it; it depends on nothing in
 * documents.ts (no cross-module bridge).
 */
import { and, asc, count, desc, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { type DbOrTx as Db } from '#lib/server/db/index.ts';
import { documents, collections, users } from '#lib/server/db/schema/index.ts';
import { logger } from '#lib/server/logger.ts';
import { resolveDocumentReadFilter, type ReadAccessContext } from './access-control';
import { buildAllTagsPredicate, mergeTagFilters } from './tag-filter';

export type DocumentPublishStatusFilter = 'published' | 'draft';

interface ActiveDocumentFilterOptions {
	collectionId?: string;
	parentDocumentId?: string | null;
	/** Exact title match, case-insensitive. Enables targeted existence lookups. */
	title?: string;
	publishStatus?: DocumentPublishStatusFilter;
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

	// Explicit caller filters — always applied when provided, independent of the
	// `recent` ordering mode (TD-5: a recent list must still honour collectionId).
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
	});
	const [row] = await db.select({ total: count() }).from(documents).where(where);
	return Number(row?.total ?? 0);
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
export async function listSidebarDocuments(
	db: Db,
	access: ReadAccessContext
): Promise<SidebarDocument[]> {
	// D-3: apply the same restricted-collection read filter as listDocuments, so the
	// sidebar tree never surfaces titles/structure from collections the actor can't
	// read. The predicate is collection-coherent (children inherit their parent's
	// collection), so whole subtrees are kept/dropped together — no orphaned nodes.
	const accessPredicate = await resolveDocumentReadFilter(db, access);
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
				eq(documents.teamId, access.teamId),
				isNull(documents.deletedAt),
				isNull(documents.archivedAt),
				accessPredicate
			)
		)
		.orderBy(asc(documents.collectionId), asc(documents.sortOrder), asc(documents.createdAt))
		.limit(SIDEBAR_DOCUMENT_LIMIT + 1);

	if (rows.length > SIDEBAR_DOCUMENT_LIMIT) {
		logger.warn('[sidebar] document cap reached — consider lazy sidebar loading', {
			teamId: access.teamId,
		});
		return rows.slice(0, SIDEBAR_DOCUMENT_LIMIT);
	}

	return rows;
}

/**
 * Lists active (non-deleted, non-archived) documents.
 *
 * - `recent: true` — orders by most-recently-updated (across all collections by
 *   default, but still scoped when `collectionId`/`parentDocumentId` is given)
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
		 * (callers acting for a user or key pass it via `reach.listed`).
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
export async function listDeletedDocuments(db: Db, access: ReadAccessContext) {
	// D-3: trash view must not surface docs from restricted collections the actor
	// can't read (same model as listDocuments).
	const accessPredicate = await resolveDocumentReadFilter(db, access);
	return db
		.select()
		.from(documents)
		.where(
			and(
				eq(documents.teamId, access.teamId),
				isNotNull(documents.deletedAt),
				accessPredicate
			)
		)
		.orderBy(desc(documents.deletedAt));
}

/**
 * Lists archived documents (not in trash) for the archive view.
 */
export async function listArchivedDocuments(db: Db, access: ReadAccessContext) {
	// D-3: archive view honours the restricted-collection read filter.
	const accessPredicate = await resolveDocumentReadFilter(db, access);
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
				eq(documents.teamId, access.teamId),
				isNull(documents.deletedAt),
				isNotNull(documents.archivedAt),
				accessPredicate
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
			bodyVersion: documents.bodyVersion,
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
