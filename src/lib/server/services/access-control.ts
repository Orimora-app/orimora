/**
 * Service-Layer Access-Control Pre-Check (ADR 0003 — Strang 1 Foundation).
 *
 * Provides `assertResourceAccess` as the single defense-in-depth pre-check
 * that mutating service functions MUST call before applying changes.
 *
 * Design (see ADR 0003 for full rationale):
 *   - Helper takes a `ServiceActor` (request-scoped) instead of raw `teamId`.
 *   - Combines team-isolation, owner-bypass, capability check, and effective
 *     resource-permission resolution in one call.
 *   - Throws `AccessDeniedError` with structured `code`. Routes map:
 *       NOT_FOUND / WRONG_TEAM → 404 (no user enumeration)
 *       NO_PERMISSION / NO_CAPABILITY → 403
 *   - System callers (bootstrap, cron, background jobs) construct an actor via
 *     `makeSystemActor(teamId)` — never a singleton (mutable teamId would race
 *     in concurrent multi-team cron iterations).
 *
 * Owner-bypass edge case (intentional, see ADR 0003):
 *   The creator/owner of a resource always passes `read` and `write` checks,
 *   even if they have explicitly set `read_only` for themselves on their own
 *   resource. Owners cannot lock themselves out — they must transfer
 *   ownership to revoke their own write access.
 */

import { and, eq, ne, or, inArray, isNull, isNotNull, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '$lib/server/db';
import {
	collections,
	collectionPermissions,
	documentPermissions,
	documents,
	users,
	groupMemberships,
	type PermissionLevel,
} from '$lib/server/db/schema';
import type { Capability } from '$lib/server/policies/capabilities';
import { loadUserCapabilities } from '$lib/server/services/capabilities';
import { AuthzError } from '$lib/server/errors';
import {
	getEffectiveCollectionPermission,
	getEffectiveCollectionPermissionsBulk,
	getEffectiveDocumentPermission,
	getEffectiveDocumentPermissionsBulk,
} from './permissions';
import { getUserGroupIds } from './groups';
import { loadAccessMap, resolveDocumentAccess, canRead } from './api-key-access';
import { hasScope, type ValidatedApiKey } from './api-keys';

// ── Constants ────────────────────────────────────────────────────────────────

/**
 * Sentinel UUID for system-initiated actions (bootstrap, cron, background jobs).
 * Stored as `actor_id` in audit logs so system actions are clearly distinguishable.
 * MUST never collide with a real user UUID — kept as the all-zero UUID.
 */
export const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000' as const;

// ── Types ────────────────────────────────────────────────────────────────────

/** Request-scoped actor passed into every refactored service function. */
export interface ServiceActor {
	userId: string;
	teamId: string;
	isSystemAdmin: boolean;
	capabilities: ReadonlySet<Capability>;
}

export type ResourceKind = 'document' | 'collection' | 'tag' | 'identity_provider';

export interface ResourceSpec {
	kind: ResourceKind;
	id: string;
}

/** Required permission level for the action being attempted. */
export type RequiredLevel = 'read' | 'write' | 'admin';

/** Structured error codes for deterministic 4xx mapping. */
export type AccessDeniedCode = 'NOT_FOUND' | 'NO_PERMISSION' | 'NO_CAPABILITY';

export class AccessDeniedError extends AuthzError {
	readonly code: AccessDeniedCode;
	readonly resource: ResourceSpec;
	readonly capability: Capability | null;

	constructor(
		code: AccessDeniedCode,
		resource: ResourceSpec,
		options: { capability?: Capability; message?: string } = {}
	) {
		super(
			options.message ??
				`Access denied (${code}) for ${resource.kind} ${resource.id}` +
					(options.capability ? ` — capability: ${options.capability}` : '')
		);
		this.name = 'AccessDeniedError';
		this.code = code;
		this.resource = resource;
		this.capability = options.capability ?? null;
	}
}

export interface AccessResult {
	/** Effective permission on the resource (null = no explicit grant, fell back to default). */
	permission: PermissionLevel | null;
	/** True iff the actor created this resource. */
	isOwner: boolean;
}

export interface AccessOptions {
	/**
	 * Capability the actor MUST have for this action. Checked BEFORE the
	 * resource lookup. Pass `undefined` for read-only / non-capability-gated checks.
	 */
	capability?: Capability;
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Factory for system-initiated actions. NOT a singleton — pro cron iteration
 * / bootstrap step a new actor is constructed with the active `teamId`.
 *
 * `isSystemAdmin: true` causes `assertResourceAccess` to bypass capability
 * and permission checks. Use sparingly and only for code with no human caller.
 */
export function makeSystemActor(teamId: string): ServiceActor {
	return {
		userId: SYSTEM_USER_ID,
		teamId,
		isSystemAdmin: true,
		capabilities: new Set(),
	};
}

/**
 * Builds a ServiceActor for an API-key (or MCP-token) owner with the owner's
 * CURRENT capabilities loaded on demand. ADR 0004 keeps API-key capabilities
 * out of the request hook (perf); surfaces that hit capability-gated services
 * load them here. Enforces `policies/CLAUDE.md` L-4: an API key never grants
 * more than its owning user has — scope and accessMap restrict further, never
 * expand. Single source of truth for "the key acts as its owner", shared by
 * MCP, REST v1 and the internal RPC so all three authorize identically.
 */
export async function serviceActorForApiKey(
	db: DbOrTx,
	apiKey: { userId: string; teamId: string }
): Promise<ServiceActor> {
	const [ownerRow] = await db
		.select({ isSystemAdmin: users.isSystemAdmin })
		.from(users)
		.where(eq(users.id, apiKey.userId))
		.limit(1);
	const capabilities = await loadUserCapabilities(db, apiKey.userId, apiKey.teamId);
	return {
		userId: apiKey.userId,
		teamId: apiKey.teamId,
		isSystemAdmin: ownerRow?.isSystemAdmin ?? false,
		capabilities,
	};
}

/**
 * Pre-check for mutating service functions.
 *
 * Pass-cases (returns AccessResult):
 *   1. System admin                                      → permission = 'admin', isOwner = false
 *   2. Owner with requiredLevel ∈ {read, write}          → permission = 'admin', isOwner = true
 *   3. Capability OK + effective permission >= required  → permission = effective, isOwner = ?
 *
 * Throw-cases (AccessDeniedError):
 *   - Capability missing                  → code: NO_CAPABILITY
 *   - Resource not in actor's team        → code: NOT_FOUND (no enumeration)
 *   - Effective permission below required → code: NO_PERMISSION
 *
 * @example
 *   await assertResourceAccess(
 *     db,
 *     actor,
 *     { kind: 'document', id: docId },
 *     'write',
 *     { capability: 'document.create' }
 *   );
 */
export async function assertResourceAccess(
	db: DbOrTx,
	actor: ServiceActor,
	resource: ResourceSpec,
	requiredLevel: RequiredLevel,
	options: AccessOptions = {}
): Promise<AccessResult> {
	// 1. System admin bypass — no DB lookup, no capability check.
	if (actor.isSystemAdmin) {
		return { permission: 'admin', isOwner: false };
	}

	// 2. Capability gate (if requested) — fail fast before DB roundtrip.
	if (options.capability && !actor.capabilities.has(options.capability)) {
		throw new AccessDeniedError('NO_CAPABILITY', resource, { capability: options.capability });
	}

	// 3. Resource existence + team isolation. Single SELECT — narrow projection.
	const ownerInfo = await loadResourceOwnerInfo(db, actor.teamId, resource);
	if (ownerInfo === null) {
		// Wrong team or non-existent — both yield NOT_FOUND to prevent enumeration.
		throw new AccessDeniedError('NOT_FOUND', resource);
	}

	const isOwner = ownerInfo.createdById !== null && ownerInfo.createdById === actor.userId;

	// 4. Owner-bypass for non-admin actions. Documented edge case: owner with
	//    self-set read_only on own resource still has write — they cannot lock
	//    themselves out. They must transfer ownership to revoke own write.
	if (isOwner && requiredLevel !== 'admin') {
		return { permission: 'admin', isOwner: true };
	}

	// 5. Resolve effective permission from ACL tables (per-user + group).
	const permission = await resolveEffectivePermission(db, actor, resource);

	// 6. Compare against required level. `null` permission means "no explicit
	//    grant" — handled as NO_PERMISSION (fail-closed). The old behaviour
	//    silently allowed reads — that drift is closed here.
	if (permission === null) {
		throw new AccessDeniedError('NO_PERMISSION', resource);
	}

	if (LEVEL_RANK[permission] < REQUIRED_RANK[requiredLevel]) {
		throw new AccessDeniedError('NO_PERMISSION', resource);
	}

	return { permission, isOwner };
}

/**
 * Guards a destructive action (delete/purge): allowed for system admins, the
 * resource owner, or holders of the given destructive capability — else throws
 * `AccessDeniedError(NO_CAPABILITY)`. Pairs with {@link assertResourceAccess}
 * (pass its `isOwner`). Lives here (the authz module) so every service —
 * documents, revisions, … — shares one definition.
 */
export function requireDestructiveCapability(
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

// ── Internal ─────────────────────────────────────────────────────────────────

const LEVEL_RANK: Record<PermissionLevel, number> = {
	read_only: 1,
	read_write: 2,
	admin: 3,
};

const REQUIRED_RANK: Record<RequiredLevel, number> = {
	read: 1,
	write: 2,
	admin: 3,
};

interface ResourceOwnerInfo {
	createdById: string | null;
}

async function loadResourceOwnerInfo(
	db: DbOrTx,
	teamId: string,
	resource: ResourceSpec
): Promise<ResourceOwnerInfo | null> {
	if (resource.kind === 'document') {
		const [row] = await db
			.select({ createdById: documents.createdById })
			.from(documents)
			.where(and(eq(documents.id, resource.id), eq(documents.teamId, teamId)))
			.limit(1);
		return row ?? null;
	}
	if (resource.kind === 'collection') {
		const [row] = await db
			.select({ createdById: collections.createdById })
			.from(collections)
			.where(and(eq(collections.id, resource.id), eq(collections.teamId, teamId)))
			.limit(1);
		return row ?? null;
	}
	// Tags use a dedicated path (`assertTagAccess` in `tag-permissions.ts`)
	// because their access model is opt-in ACL + capability-baseline rather
	// than per-resource ACL with owner-bypass. `assertResourceAccess` is
	// never the right entry point for tags.
	throw new Error(
		`assertResourceAccess does not support resource.kind='${resource.kind}' — use the dedicated tag access helper instead`
	);
}

async function resolveEffectivePermission(
	db: DbOrTx,
	actor: ServiceActor,
	resource: ResourceSpec
): Promise<PermissionLevel | null> {
	if (resource.kind === 'document') {
		return getEffectiveDocumentPermission(db, actor.userId, actor.teamId, resource.id);
	}
	return getEffectiveCollectionPermission(db, actor.userId, actor.teamId, resource.id);
}

// ── Bulk-Filter (closes F-02-011 N+1) ────────────────────────────────────────

/**
 * Bulk equivalent of `assertResourceAccess` for read-list contexts.
 *
 * Filters a candidate list of resources down to the subset the actor can read,
 * using one bulk permission lookup instead of one `assertResourceAccess` call
 * per resource. Replaces the `for { try assertResourceAccess; push } catch
 * AccessDeniedError { skip }` loop pattern that linear-scaled DB queries with
 * input size.
 *
 * Semantics match `assertResourceAccess(..., 'read')`:
 *   - System admin → all resources pass (zero DB round-trips).
 *   - Owner-bypass → owners always pass for `read`/`write` (caller controls
 *     `requiredLevel`; this helper is hardcoded to `'read'` because that is
 *     the only level a list-context filter is meaningful for — write/admin
 *     operations are per-resource and use `assertResourceAccess` directly).
 *   - Capability gate (if `options.capability` set) → fails the entire batch
 *     fast (returns []) just like `assertResourceAccess` would throw on each
 *     resource. Bulk variant intentionally does NOT throw — empty result IS
 *     the "no permission" signal for filter contexts.
 *   - Foreign-team or non-existent IDs in the input list are silently dropped
 *     (same as single-call NOT_FOUND → caller would catch and skip).
 *
 * Cost: capability-check + 1 owner-lookup query + 1 bulk-ACL query, regardless
 * of input size. For documents the bulk-ACL itself may issue 2 follow-up
 * queries (collection lookup + collection-bulk-ACL) — see
 * `getEffectiveDocumentPermissionsBulk`.
 *
 * @returns IDs in the SAME order as input (filtered subset).
 */
export async function filterReadableResources(
	db: DbOrTx,
	actor: ServiceActor,
	kind: 'document' | 'collection',
	resourceIds: readonly string[],
	options: AccessOptions = {}
): Promise<string[]> {
	if (resourceIds.length === 0) return [];

	if (actor.isSystemAdmin) return [...resourceIds];

	if (options.capability && !actor.capabilities.has(options.capability)) {
		return [];
	}

	const ownerInfos = await loadResourceOwnerInfosBulk(db, actor.teamId, kind, resourceIds);

	const inTeam = new Set(ownerInfos.keys());
	const owners = new Set<string>();
	const candidates: string[] = [];

	for (const id of resourceIds) {
		if (!inTeam.has(id)) continue;
		const ownerId = ownerInfos.get(id);
		if (ownerId !== undefined && ownerId === actor.userId) {
			owners.add(id);
		}
		candidates.push(id);
	}

	const needsAclLookup = candidates.filter((id) => !owners.has(id));

	const acl =
		kind === 'document'
			? await getEffectiveDocumentPermissionsBulk(
					db,
					actor.userId,
					actor.teamId,
					needsAclLookup
				)
			: await getEffectiveCollectionPermissionsBulk(
					db,
					actor.userId,
					actor.teamId,
					needsAclLookup
				);

	const allowed: string[] = [];
	for (const id of candidates) {
		if (owners.has(id)) {
			allowed.push(id);
			continue;
		}
		if (acl.get(id) !== null && acl.get(id) !== undefined) {
			allowed.push(id);
		}
	}
	return allowed;
}

/**
 * Bulk-loads `(id, createdById)` for a set of collection or document IDs,
 * filtered to the actor's team. Returns `Map<id, createdById|null>`.
 * Foreign-team and non-existent IDs are silently absent.
 */
async function loadResourceOwnerInfosBulk(
	db: DbOrTx,
	teamId: string,
	kind: 'document' | 'collection',
	resourceIds: readonly string[]
): Promise<Map<string, string | null>> {
	const map = new Map<string, string | null>();
	if (resourceIds.length === 0) return map;

	if (kind === 'document') {
		const rows = await db
			.select({ id: documents.id, createdById: documents.createdById })
			.from(documents)
			.where(and(inArray(documents.id, [...resourceIds]), eq(documents.teamId, teamId)));
		for (const row of rows) map.set(row.id, row.createdById);
		return map;
	}
	const rows = await db
		.select({ id: collections.id, createdById: collections.createdById })
		.from(collections)
		.where(and(inArray(collections.id, [...resourceIds]), eq(collections.teamId, teamId)));
	for (const row of rows) map.set(row.id, row.createdById);
	return map;
}

// ── Read-access (restricted-collection-aware) ────────────────────────────────
//
// The READ model differs from the WRITE model that `assertResourceAccess`
// implements:
//   - WRITE: owner OR explicit ACL OR system-admin (a `null` ACL = deny).
//   - READ:  open to the whole team UNLESS the parent collection is restricted,
//            in which case owner OR explicit (doc- or collection-level) ACL is
//            required. This mirrors `listCollections`' "unrestricted OR has
//            permission" filter.
//
// Therefore reads MUST NOT use `assertResourceAccess(..., 'read')` — that helper
// fail-closes on a `null` ACL and would hide every document in an *unrestricted*
// collection from non-owners. The helpers below encode the correct read model
// and are the single source of truth for single-document and list-document read
// gating (H-1 / H-2).

/**
 * Minimal request-scoped identity for read filtering. `ServiceActor` is
 * structurally assignable to this (it has all three fields), so route handlers
 * can pass `toServiceActor(event)` and page loaders an inline object.
 */
export interface ReadAccessContext {
	userId: string;
	teamId: string;
	isSystemAdmin: boolean;
}

/** Just enough of a document row to decide read access without a re-fetch. */
export interface DocumentReadTarget {
	id: string;
	collectionId: string | null;
	createdById: string | null;
}

/**
 * Restricted-collection-aware read check for a SINGLE document.
 *
 * Returns true iff the actor may read `doc`:
 *   - system admin                                   → true
 *   - document owner                                 → true
 *   - document not in any collection                 → true (team default)
 *   - parent collection is not restricted            → true (team default)
 *   - parent collection IS restricted                → true iff an effective
 *     doc-level or collection-level permission exists
 *
 * The caller is responsible for having already scoped `doc` to the actor's team
 * (e.g. via `findDocument(db, id, teamId)`); a `collectionId` that points at a
 * foreign/absent collection is treated as "no restriction" since the document
 * itself is already team-owned.
 */
export async function canReadDocument(
	db: DbOrTx,
	access: ReadAccessContext,
	doc: DocumentReadTarget
): Promise<boolean> {
	if (access.isSystemAdmin) return true;
	if (doc.createdById !== null && doc.createdById === access.userId) return true;
	if (doc.collectionId === null) return true;

	const [col] = await db
		.select({ isRestricted: collections.isRestricted })
		.from(collections)
		.where(and(eq(collections.id, doc.collectionId), eq(collections.teamId, access.teamId)))
		.limit(1);

	if (!col || !col.isRestricted) return true;

	const permission = await getEffectiveDocumentPermission(
		db,
		access.userId,
		access.teamId,
		doc.id
	);
	return permission !== null;
}

/** Owning document of an attachment, with the fields needed to authorize a read. */
export interface AttachmentDocumentTarget extends DocumentReadTarget {
	publishedAt: Date | null;
}

export interface AttachmentReadTarget {
	teamId: string;
	/** Public URL path as stored in document content, e.g. `/uploads/attachments/<team>/<file>`. */
	urlPath: string;
	/** The attachment row's linked document, if any — used only for the cookie path. */
	ownerDoc: AttachmentDocumentTarget | null;
}

/**
 * Read-authorization for an attachment's bytes (the `/uploads/attachments/...`
 * file endpoint). Bridges the two caller kinds, fail-closed:
 *
 *  - **Cookie session** (`apiKey` absent): the team-default read model on the
 *    attachment's linked document. A dangling attachment (no linked document, e.g.
 *    a team logo) stays team-readable, matching historical behaviour; otherwise
 *    `canReadDocument` decides (restricted-collection-aware).
 *  - **API key / folder-share token** (`apiKey` present): CONTENT-based — the token
 *    may read the bytes iff the URL is referenced by the content of at least one
 *    document it may read: `read` scope, `publishedOnly` ⇒ a *published* document,
 *    and the key's access map (`resolveDocumentAccess` — honours doc overrides and
 *    collection scope). It deliberately does NOT trust `attachments.documentId`:
 *    that link is null/stale for AI-generated images, FK set-null on delete, and
 *    cross-document reuse, which would wrongly deny a legitimately shared image.
 *    A token never falls through to the owner-true cookie model.
 */
/**
 * The SQL conditions a `publishedOnly` folder-share token adds to a `documents`
 * read so it only ever sees published rows (L-AUDIT-2). The single named source
 * for this invariant — reused by {@link canReadAttachment} and the collection-zip
 * export. Returns `[]` for a normal key/cookie caller (no extra restriction).
 * The `lint:published-only` gate guards content-returning v1 readers that forget it.
 */
export function publishedOnlyConditions(publishedOnly: boolean): SQL[] {
	return publishedOnly ? [isNotNull(documents.publishedAt)] : [];
}

export async function canReadAttachment(
	db: DbOrTx,
	actor: { user: ReadAccessContext; apiKey?: ValidatedApiKey | null },
	attachment: AttachmentReadTarget
): Promise<boolean> {
	const apiKey = actor.apiKey ?? null;

	if (apiKey) {
		if (!hasScope(apiKey, 'read')) return false;

		// Documents whose content references this attachment URL. Content is the
		// canonical ProseMirror JSON (kept current from Yjs by the collab mirror);
		// the src is stored as the relative urlPath, so a jsonb→text LIKE matches.
		const conditions = [
			eq(documents.teamId, attachment.teamId),
			isNull(documents.deletedAt),
			sql`${documents.content}::text LIKE ${'%' + attachment.urlPath + '%'}`,
		];
		conditions.push(...publishedOnlyConditions(apiKey.publishedOnly));

		const refs = await db
			.select({ id: documents.id, collectionId: documents.collectionId })
			.from(documents)
			.where(and(...conditions))
			.limit(100);
		if (refs.length === 0) return false;

		const map = await loadAccessMap(db, apiKey);
		return refs.some((d) => canRead(resolveDocumentAccess(map, d.id, d.collectionId)));
	}

	// Cookie session: unchanged team-default model on the linked document.
	if (attachment.ownerDoc === null) return true;
	return canReadDocument(db, actor.user, attachment.ownerDoc);
}

/**
 * Restricted-collection-aware access check for a COLLECTION (the "can the actor
 * see/use this collection" gate that `listCollections` implements). Used where
 * the strict owner/ACL write model would be too aggressive — e.g. choosing a
 * destination collection for a document move (L-5): blocking moves into a
 * restricted collection the actor was excluded from, without breaking moves into
 * shared unrestricted collections.
 *
 *   - system admin                  → true
 *   - collection owner              → true
 *   - collection is not restricted  → true (team default)
 *   - collection is restricted      → true iff an effective collection
 *                                      permission (direct or via group) exists
 *
 * Returns false when the collection does not exist in the actor's team.
 */
export async function canAccessCollection(
	db: DbOrTx,
	access: ReadAccessContext,
	collectionId: string
): Promise<boolean> {
	if (access.isSystemAdmin) return true;

	const [col] = await db
		.select({ createdById: collections.createdById, isRestricted: collections.isRestricted })
		.from(collections)
		.where(and(eq(collections.id, collectionId), eq(collections.teamId, access.teamId)))
		.limit(1);

	if (!col) return false;
	if (col.createdById !== null && col.createdById === access.userId) return true;
	if (!col.isRestricted) return true;

	const permission = await getEffectiveCollectionPermission(
		db,
		access.userId,
		access.teamId,
		collectionId
	);
	return permission !== null;
}

/**
 * Throwing variant of {@link canReadDocument}. Throws `AccessDeniedError`
 * (NOT_FOUND) on deny so routes/loaders surface a generic 404 — a restricted
 * document the actor cannot see is indistinguishable from a non-existent one
 * (no enumeration leak).
 */
export async function assertDocumentReadable(
	db: DbOrTx,
	access: ReadAccessContext,
	doc: DocumentReadTarget
): Promise<void> {
	if (await canReadDocument(db, access, doc)) return;
	throw new AccessDeniedError('NOT_FOUND', { kind: 'document', id: doc.id });
}

/**
 * Read-gate by document id: fetches the team-scoped, non-trashed document and
 * asserts the actor may read it (restricted-collection-aware model). Throws
 * `AccessDeniedError(NOT_FOUND)` for a team miss, a trashed doc, or no read
 * access — one generic 404, no enumeration leak.
 *
 * Use this for read-only paths (history, diff, checkpoint list, …) instead of
 * `assertResourceAccess(..., 'read')`, which fail-closes on a `null` ACL and would
 * wrongly hide documents in *unrestricted* collections from non-owners (see the
 * read-model note above).
 */
export async function assertDocumentReadableById(
	db: DbOrTx,
	access: ReadAccessContext,
	documentId: string
): Promise<void> {
	const [doc] = await db
		.select({
			id: documents.id,
			collectionId: documents.collectionId,
			createdById: documents.createdById,
		})
		.from(documents)
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, access.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	if (!doc) throw new AccessDeniedError('NOT_FOUND', { kind: 'document', id: documentId });
	await assertDocumentReadable(db, access, doc);
}

/**
 * Builds a SQL `WHERE` fragment that keeps only documents the actor may read,
 * for use in list queries over the `documents` table (H-2). Implements the same
 * read model as {@link canReadDocument} as a single correlated predicate:
 *
 *   document.collection_id IS NULL
 *   OR document.created_by_id = :userId            -- owner
 *   OR <collection is unrestricted>
 *   OR <collection-level ACL for user/groups>
 *   OR <document-level ACL for user/groups>
 *
 * All values are bound parameters (no `sql.raw`) — the `groupIds` originate from
 * `getUserGroupIds` (DB-derived UUIDs), never from client input. Callers that
 * have a system-admin actor should skip this predicate entirely (admins read
 * everything); see `resolveDocumentReadFilter` usage in the documents service.
 */
export function buildDocumentReadAccessPredicate(
	access: ReadAccessContext,
	groupIds: readonly string[]
): SQL {
	const docGroupClause =
		groupIds.length > 0
			? sql` OR dp.group_id IN (${sql.join(
					groupIds.map((g) => sql`${g}::uuid`),
					sql`, `
				)})`
			: sql``;
	const colGroupClause =
		groupIds.length > 0
			? sql` OR cp.group_id IN (${sql.join(
					groupIds.map((g) => sql`${g}::uuid`),
					sql`, `
				)})`
			: sql``;

	return sql`(
		${documents.collectionId} IS NULL
		OR ${documents.createdById} = ${access.userId}::uuid
		OR EXISTS (
			SELECT 1 FROM ${collections} AS c
			WHERE c.id = ${documents.collectionId}
			  AND c.team_id = ${access.teamId}::uuid
			  AND c.is_restricted = FALSE
		)
		OR EXISTS (
			SELECT 1 FROM ${collectionPermissions} AS cp
			WHERE cp.collection_id = ${documents.collectionId}
			  AND (cp.user_id = ${access.userId}::uuid${colGroupClause})
		)
		OR EXISTS (
			SELECT 1 FROM ${documentPermissions} AS dp
			WHERE dp.document_id = ${documents.id}
			  AND (dp.user_id = ${access.userId}::uuid${docGroupClause})
		)
	)`;
}

/**
 * Resolves the restricted-collection read filter for list/search queries over
 * the `documents` table: `undefined` for system admins / no actor (read
 * everything), otherwise the bound predicate from
 * {@link buildDocumentReadAccessPredicate} with the actor's group ids loaded
 * from the DB. This is the single helper every document list/search/aggregate
 * read path should AND into its `WHERE` (H-1/H-2 read model).
 */
export async function resolveDocumentReadFilter(
	db: DbOrTx,
	access: ReadAccessContext | undefined
): Promise<SQL | undefined> {
	if (!access || access.isSystemAdmin) return undefined;
	const groupIds = await getUserGroupIds(db, access.userId, access.teamId);
	return buildDocumentReadAccessPredicate(access, groupIds);
}

/**
 * Returns the team user IDs that may READ `doc` — the inverse of
 * {@link buildDocumentReadAccessPredicate} (users-for-a-document instead of
 * documents-for-a-user). Used to scope team-wide fan-outs (notifications, web
 * push) so a restricted-collection document's title is not pushed to a member
 * excluded from it (A3-H-15).
 *
 * Mirrors the same five read conditions as the predicate and MUST stay in sync:
 * unrestricted/no-collection (everyone) · system admin · document owner ·
 * collection-level grant (direct or via group) · document-level grant (direct or
 * via group). Single query; fast-path returns all team members for the common
 * unrestricted case.
 */
export async function listDocumentReaderIds(
	db: DbOrTx,
	teamId: string,
	doc: DocumentReadTarget,
	excludeUserId?: string
): Promise<string[]> {
	const teamScope = excludeUserId
		? and(eq(users.teamId, teamId), ne(users.id, excludeUserId))
		: eq(users.teamId, teamId);

	let restricted = false;
	if (doc.collectionId) {
		const [col] = await db
			.select({ isRestricted: collections.isRestricted })
			.from(collections)
			.where(and(eq(collections.id, doc.collectionId), eq(collections.teamId, teamId)))
			.limit(1);
		restricted = col?.isRestricted ?? false;
	}

	// Fast path: unrestricted (or uncollected) documents are team-readable.
	if (!restricted) {
		const rows = await db.select({ id: users.id }).from(users).where(teamScope);
		return rows.map((r) => r.id);
	}

	const ownerClause = doc.createdById ? eq(users.id, doc.createdById) : sql`FALSE`;
	const rows = await db
		.selectDistinct({ id: users.id })
		.from(users)
		.where(
			and(
				teamScope,
				or(
					eq(users.isSystemAdmin, true),
					ownerClause,
					sql`EXISTS (SELECT 1 FROM ${collectionPermissions} cp WHERE cp.collection_id = ${doc.collectionId}::uuid AND cp.user_id = ${users.id})`,
					sql`EXISTS (SELECT 1 FROM ${collectionPermissions} cp JOIN ${groupMemberships} gm ON gm.group_id = cp.group_id WHERE cp.collection_id = ${doc.collectionId}::uuid AND gm.user_id = ${users.id})`,
					sql`EXISTS (SELECT 1 FROM ${documentPermissions} dp WHERE dp.document_id = ${doc.id}::uuid AND dp.user_id = ${users.id})`,
					sql`EXISTS (SELECT 1 FROM ${documentPermissions} dp JOIN ${groupMemberships} gm ON gm.group_id = dp.group_id WHERE dp.document_id = ${doc.id}::uuid AND gm.user_id = ${users.id})`
				)
			)
		);
	return rows.map((r) => r.id);
}
