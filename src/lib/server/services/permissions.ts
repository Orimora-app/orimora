import { eq, and, or, inArray, isNull, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db';
import {
	collectionPermissions,
	collections,
	documentPermissions,
	documents,
	type PermissionLevel,
} from '../db/schema';
import { getUserGroupIds } from './groups';

export const setPermissionSchema = z
	.object({
		resourceType: z.enum(['collection', 'document']),
		resourceId: z.string().uuid(),
		userId: z.string().uuid().optional(),
		groupId: z.string().uuid().optional(),
		permission: z.enum(['read_only', 'read_write', 'admin']),
	})
	.refine((d) => (d.userId && !d.groupId) || (!d.userId && d.groupId), {
		message: 'Exactly one of userId or groupId must be set',
	});

/**
 * Sets (upsert) a permission for a user or group on a collection or document.
 *
 * Defense-in-Depth (closes F-02-009):
 *   1. Verify the resource (collection or document) belongs to `teamId`
 *      BEFORE any write — silent no-op return if not (caller treats as "not found"
 *      to avoid cross-team enumeration). Belt-and-suspenders to the route-layer
 *      check; if the route is ever bypassed the service still refuses to mutate
 *      a foreign team's ACL row.
 *   2. Every UPDATE/INSERT pins `teamId` in WHERE / VALUES so even with a
 *      mismatched `existing.id` the bound row would have to live in this team.
 *
 * Returns `true` when a row was written, `false` when the resource was not
 * found in this team (defensive no-op).
 */
export async function setPermission(
	db: DbOrTx,
	teamId: string,
	opts: {
		resourceType: 'collection' | 'document';
		resourceId: string;
		userId?: string;
		groupId?: string;
		permission: PermissionLevel;
	}
): Promise<boolean> {
	const { resourceType, resourceId, userId, groupId, permission } = opts;

	if (!(await resourceBelongsToTeam(db, teamId, resourceType, resourceId))) {
		return false;
	}

	if (resourceType === 'collection') {
		if (userId) {
			await upsertCollectionUserPermission(db, teamId, resourceId, userId, permission);
		} else if (groupId) {
			await upsertCollectionGroupPermission(db, teamId, resourceId, groupId, permission);
		}
		return true;
	}

	if (userId) {
		await upsertDocumentUserPermission(db, teamId, resourceId, userId, permission);
	} else if (groupId) {
		await upsertDocumentGroupPermission(db, teamId, resourceId, groupId, permission);
	}
	return true;
}

// ── Internal helpers ─────────────────────────────────────────────────────────

async function resourceBelongsToTeam(
	db: DbOrTx,
	teamId: string,
	resourceType: 'collection' | 'document',
	resourceId: string
): Promise<boolean> {
	if (resourceType === 'collection') {
		const [row] = await db
			.select({ id: collections.id })
			.from(collections)
			.where(
				and(
					eq(collections.id, resourceId),
					eq(collections.teamId, teamId),
					isNull(collections.deletedAt)
				)
			)
			.limit(1);
		return !!row;
	}
	const [row] = await db
		.select({ id: documents.id })
		.from(documents)
		.where(
			and(
				eq(documents.id, resourceId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	return !!row;
}

// M-5: these four helpers were `SELECT … then UPDATE-or-INSERT`. Under
// concurrency the losing INSERT raced into a unique-constraint violation
// (surfaced as a 500) instead of behaving idempotently. They now use
// `INSERT … ON CONFLICT DO UPDATE` keyed on the partial unique indexes
// (`*_perm_user_unique` / `*_perm_group_unique`, predicated on the target
// column being non-null), making concurrent upserts atomic and idempotent.

async function upsertCollectionUserPermission(
	db: DbOrTx,
	teamId: string,
	collectionId: string,
	userId: string,
	permission: PermissionLevel
) {
	await db
		.insert(collectionPermissions)
		.values({ collectionId, teamId, userId, permission })
		.onConflictDoUpdate({
			target: [collectionPermissions.collectionId, collectionPermissions.userId],
			targetWhere: isNotNull(collectionPermissions.userId),
			set: { permission, updatedAt: new Date() },
		});
}

async function upsertCollectionGroupPermission(
	db: DbOrTx,
	teamId: string,
	collectionId: string,
	groupId: string,
	permission: PermissionLevel
) {
	await db
		.insert(collectionPermissions)
		.values({ collectionId, teamId, groupId, permission })
		.onConflictDoUpdate({
			target: [collectionPermissions.collectionId, collectionPermissions.groupId],
			targetWhere: isNotNull(collectionPermissions.groupId),
			set: { permission, updatedAt: new Date() },
		});
}

async function upsertDocumentUserPermission(
	db: DbOrTx,
	teamId: string,
	documentId: string,
	userId: string,
	permission: PermissionLevel
) {
	await db
		.insert(documentPermissions)
		.values({ documentId, teamId, userId, permission })
		.onConflictDoUpdate({
			target: [documentPermissions.documentId, documentPermissions.userId],
			targetWhere: isNotNull(documentPermissions.userId),
			set: { permission, updatedAt: new Date() },
		});
}

async function upsertDocumentGroupPermission(
	db: DbOrTx,
	teamId: string,
	documentId: string,
	groupId: string,
	permission: PermissionLevel
) {
	await db
		.insert(documentPermissions)
		.values({ documentId, teamId, groupId, permission })
		.onConflictDoUpdate({
			target: [documentPermissions.documentId, documentPermissions.groupId],
			targetWhere: isNotNull(documentPermissions.groupId),
			set: { permission, updatedAt: new Date() },
		});
}

const PERMISSION_RANK: Record<PermissionLevel, number> = {
	read_only: 1,
	read_write: 2,
	admin: 3,
};

/**
 * What every team member holds on an OPEN (non-restricted) collection and on
 * documents outside any collection (design doc 2026-08-13 §3.4a) — the UI
 * promise "Everyone in the workspace can access this collection" (OC-1). The
 * capability layer stays the second, independent gate; deliberately NOT
 * `admin`, so permission management and destructive actions keep requiring an
 * explicit grant or ownership.
 */
export const TEAM_DEFAULT_PERMISSION: PermissionLevel = 'read_write';

/**
 * Collection exists in `teamId` and is not restricted → `TEAM_DEFAULT_PERMISSION`,
 * else `null`. Team-scoped and fail-closed (OC-5): dangling/foreign references
 * deny — never mirror the retired `canReadDocument` fail-open shortcut.
 * Soft-deleted collections are intentionally NOT filtered (restricted stays
 * restricted through trash+restore, open stays open).
 */
async function teamDefaultForCollection(
	db: DbOrTx,
	teamId: string,
	collectionId: string
): Promise<PermissionLevel | null> {
	const [col] = await db
		.select({ isRestricted: collections.isRestricted })
		.from(collections)
		.where(and(eq(collections.id, collectionId), eq(collections.teamId, teamId)))
		.limit(1);
	if (col && !col.isRestricted) return TEAM_DEFAULT_PERMISSION;
	return null;
}

/**
 * Computes the effective permission a user has on a collection.
 * Explicit grants first (direct user + group, highest wins); with no explicit
 * grant, an open (non-restricted) collection in the team yields
 * `TEAM_DEFAULT_PERMISSION` (OC-1). `null` only for restricted collections
 * without a grant and for dangling/foreign references (fail-closed, OC-5).
 */
export async function getEffectiveCollectionPermission(
	db: DbOrTx,
	userId: string,
	teamId: string,
	collectionId: string
): Promise<PermissionLevel | null> {
	const groupIds = await getUserGroupIds(db, userId, teamId);

	const conditions = [
		eq(collectionPermissions.collectionId, collectionId),
		or(
			eq(collectionPermissions.userId, userId),
			...(groupIds.length > 0 ? [inArray(collectionPermissions.groupId, groupIds)] : [])
		),
	].filter(Boolean);

	const rows = await db
		.select({ permission: collectionPermissions.permission })
		.from(collectionPermissions)
		.where(and(...conditions));

	if (rows.length === 0) {
		return teamDefaultForCollection(db, teamId, collectionId);
	}

	let best: PermissionLevel = 'read_only';
	for (const row of rows) {
		if (PERMISSION_RANK[row.permission] > PERMISSION_RANK[best]) {
			best = row.permission;
		}
	}
	return best;
}

/**
 * Computes the effective permission a user has on a document.
 * Resolution order (design doc 2026-08-13 §5):
 *   1. document-level ACL (direct user + group, highest wins)
 *   2. collection-level ACL
 *   3. document outside any collection → `TEAM_DEFAULT_PERMISSION` (§3.4a)
 *   4. open (non-restricted) collection in the team → `TEAM_DEFAULT_PERMISSION`
 *   5. otherwise `null` (fail-closed — restricted without grant, foreign team,
 *      dangling reference)
 */
export async function getEffectiveDocumentPermission(
	db: DbOrTx,
	userId: string,
	teamId: string,
	documentId: string
): Promise<PermissionLevel | null> {
	const groupIds = await getUserGroupIds(db, userId, teamId);

	const docConditions = [
		eq(documentPermissions.documentId, documentId),
		or(
			eq(documentPermissions.userId, userId),
			...(groupIds.length > 0 ? [inArray(documentPermissions.groupId, groupIds)] : [])
		),
	].filter(Boolean);

	const docRows = await db
		.select({ permission: documentPermissions.permission })
		.from(documentPermissions)
		.where(and(...docConditions));

	if (docRows.length > 0) {
		let best: PermissionLevel = 'read_only';
		for (const row of docRows) {
			if (PERMISSION_RANK[row.permission] > PERMISSION_RANK[best]) {
				best = row.permission;
			}
		}
		return best;
	}

	// Team-scoped on purpose: a documentId from another team must resolve to
	// `null` here even though callers (assertResourceAccess) already enforce
	// team isolation — the team default below must never leak cross-team.
	const [doc] = await db
		.select({ collectionId: documents.collectionId })
		.from(documents)
		.where(and(eq(documents.id, documentId), eq(documents.teamId, teamId)))
		.limit(1);

	if (!doc) return null;

	if (doc.collectionId) {
		return getEffectiveCollectionPermission(db, userId, teamId, doc.collectionId);
	}

	// §3.4 option (a): no collection ⇒ same team default as an open collection.
	return TEAM_DEFAULT_PERMISSION;
}

// ── Bulk-Resolver (closes F-02-011 N+1) ──────────────────────────────────────
//
// Single-resource resolvers above stay for `assertResourceAccess` which is
// always per-resource. For list-context callers (team export, future bulk
// endpoints) the bulk-variants below collapse N×{groupIds + ACL} into 2 SQL
// statements regardless of resource count: one `getUserGroupIds` plus one
// `IN (...)` join. The `for { assertResourceAccess }`-loop in
// `collection-zip.ts:303` is the canonical hotspot — see
// `filterReadableResources` in `access-control.ts` for the pattern.

/**
 * Bulk-resolves the effective collection permission for many collection IDs at once.
 *
 * Mirrors `getEffectiveCollectionPermission`: explicit grants first, then the
 * open-collection team default (team-scoped, fail-closed — OC-1/OC-5). A `null`
 * value therefore means "restricted without grant, foreign team, or dangling
 * reference" — deny.
 *
 * Empty input → empty Map (zero queries).
 */
export async function getEffectiveCollectionPermissionsBulk(
	db: DbOrTx,
	userId: string,
	teamId: string,
	collectionIds: readonly string[]
): Promise<Map<string, PermissionLevel | null>> {
	const result = new Map<string, PermissionLevel | null>();
	if (collectionIds.length === 0) return result;

	for (const id of collectionIds) result.set(id, null);

	const groupIds = await getUserGroupIds(db, userId, teamId);

	const rows = await db
		.select({
			collectionId: collectionPermissions.collectionId,
			permission: collectionPermissions.permission,
		})
		.from(collectionPermissions)
		.where(
			and(
				inArray(collectionPermissions.collectionId, [...collectionIds]),
				or(
					eq(collectionPermissions.userId, userId),
					...(groupIds.length > 0
						? [inArray(collectionPermissions.groupId, groupIds)]
						: [])
				)
			)
		);

	for (const row of rows) {
		const current = result.get(row.collectionId);
		if (current === undefined) continue;
		if (current === null || PERMISSION_RANK[row.permission] > PERMISSION_RANK[current]) {
			result.set(row.collectionId, row.permission);
		}
	}

	// Team default for open collections without an explicit grant — the bulk
	// twin of `teamDefaultForCollection`. Team-scoped and fail-closed: ids that
	// don't match (foreign team, dangling, restricted) simply stay `null`.
	const withoutGrant = [...result.entries()]
		.filter(([, perm]) => perm === null)
		.map(([id]) => id);
	if (withoutGrant.length > 0) {
		const openCols = await db
			.select({ id: collections.id })
			.from(collections)
			.where(
				and(
					inArray(collections.id, withoutGrant),
					eq(collections.teamId, teamId),
					eq(collections.isRestricted, false)
				)
			);
		for (const row of openCols) result.set(row.id, TEAM_DEFAULT_PERMISSION);
	}

	return result;
}

/**
 * Bulk-resolves the effective document permission for many document IDs at once.
 *
 * Mirrors `getEffectiveDocumentPermission` (per-doc) resolution rules:
 *   1. direct document-level ACL wins,
 *   2. else the parent collection ACL,
 *   3. else no collection → `TEAM_DEFAULT_PERMISSION` (§3.4a),
 *   4. else open collection in the team → `TEAM_DEFAULT_PERMISSION` (via the
 *      collection bulk resolver),
 *   5. else `null` (fail-closed).
 *
 * Costs at most 5 queries regardless of input size: groupIds + doc-ACL +
 * doc-collection-lookup + collection-ACL-bulk + open-collection-lookup (the
 * last three only if any docs lack a direct grant).
 *
 * Empty input → empty Map (zero queries).
 */
export async function getEffectiveDocumentPermissionsBulk(
	db: DbOrTx,
	userId: string,
	teamId: string,
	documentIds: readonly string[]
): Promise<Map<string, PermissionLevel | null>> {
	const result = new Map<string, PermissionLevel | null>();
	if (documentIds.length === 0) return result;

	for (const id of documentIds) result.set(id, null);

	const groupIds = await getUserGroupIds(db, userId, teamId);

	const docRows = await db
		.select({
			documentId: documentPermissions.documentId,
			permission: documentPermissions.permission,
		})
		.from(documentPermissions)
		.where(
			and(
				inArray(documentPermissions.documentId, [...documentIds]),
				or(
					eq(documentPermissions.userId, userId),
					...(groupIds.length > 0 ? [inArray(documentPermissions.groupId, groupIds)] : [])
				)
			)
		);

	for (const row of docRows) {
		const current = result.get(row.documentId);
		if (current === undefined) continue;
		if (current === null || PERMISSION_RANK[row.permission] > PERMISSION_RANK[current]) {
			result.set(row.documentId, row.permission);
		}
	}

	const docsWithoutDirect = [...result.entries()]
		.filter(([, perm]) => perm === null)
		.map(([id]) => id);

	if (docsWithoutDirect.length === 0) return result;

	const docCollectionRows = await db
		.select({ id: documents.id, collectionId: documents.collectionId })
		.from(documents)
		.where(and(inArray(documents.id, docsWithoutDirect), eq(documents.teamId, teamId)));

	// §3.4 option (a): documents without a collection (row found in the team,
	// `collection_id IS NULL`) get the team default. Docs whose row was NOT
	// found (foreign team / deleted) stay `null` — fail-closed.
	for (const row of docCollectionRows) {
		if (row.collectionId === null) result.set(row.id, TEAM_DEFAULT_PERMISSION);
	}

	const collectionIds = [
		...new Set(
			docCollectionRows.map((r) => r.collectionId).filter((id): id is string => id !== null)
		),
	];

	if (collectionIds.length === 0) return result;

	const collectionPerms = await getEffectiveCollectionPermissionsBulk(
		db,
		userId,
		teamId,
		collectionIds
	);

	for (const row of docCollectionRows) {
		if (!row.collectionId) continue;
		const inherited = collectionPerms.get(row.collectionId);
		if (inherited != null) result.set(row.id, inherited);
	}

	return result;
}
