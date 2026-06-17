import { eq, and, inArray, isNull, isNotNull } from 'drizzle-orm';
import type { DbOrTx } from '../db';
import { tagPermissions, tags, users, groups } from '../db/schema';
import type { PermissionLevel } from '../db/schema';
import type { Capability } from '../policies/capabilities';
import { z } from 'zod';
import { AccessDeniedError, type ServiceActor } from './access-control';
import { getUserGroupIds } from './groups';

export const setTagPermissionSchema = z
	.object({
		tagId: z.string().uuid(),
		permission: z.enum(['read_only', 'read_write', 'admin']),
		userId: z.string().uuid().optional(),
		groupId: z.string().uuid().optional(),
	})
	.refine(
		(data) =>
			(data.userId !== undefined && data.groupId === undefined) ||
			(data.userId === undefined && data.groupId !== undefined),
		{ message: 'Exactly one of userId or groupId must be provided' }
	);

export const removeTagPermissionSchema = z
	.object({
		tagId: z.string().uuid(),
		userId: z.string().uuid().optional(),
		groupId: z.string().uuid().optional(),
	})
	.refine(
		(data) =>
			(data.userId !== undefined && data.groupId === undefined) ||
			(data.userId === undefined && data.groupId !== undefined),
		{ message: 'Exactly one of userId or groupId must be provided' }
	);

export interface TagPermissionEntry {
	id: string;
	tagId: string;
	teamId: string;
	permission: PermissionLevel;
	userId: string | null;
	groupId: string | null;
	userName: string | null;
	userEmail: string | null;
	groupName: string | null;
	createdAt: Date;
}

/**
 * Lists all ACL entries for a tag, with resolved user/group names.
 */
export async function listTagPermissions(db: DbOrTx, tagId: string): Promise<TagPermissionEntry[]> {
	const rows = await db
		.select({
			id: tagPermissions.id,
			tagId: tagPermissions.tagId,
			teamId: tagPermissions.teamId,
			permission: tagPermissions.permission,
			userId: tagPermissions.userId,
			groupId: tagPermissions.groupId,
			userName: users.name,
			userEmail: users.email,
			groupName: groups.name,
			createdAt: tagPermissions.createdAt,
		})
		.from(tagPermissions)
		.leftJoin(users, eq(tagPermissions.userId, users.id))
		.leftJoin(groups, eq(tagPermissions.groupId, groups.id))
		.where(eq(tagPermissions.tagId, tagId))
		.orderBy(tagPermissions.createdAt);

	return rows as TagPermissionEntry[];
}

/**
 * Sets (upserts) an ACL entry for a user or group on a tag.
 *
 * Bonus-fix shipped with F-02-004 regression coverage: the legacy
 * implementation passed a single-column conflict target
 * (`tagPermissions.userId` resp. `groupId`) to `onConflictDoUpdate`. The
 * actual partial-unique indexes in the schema (`tag_perm_user_unique`,
 * `tag_perm_group_unique`) are COMPOUND on `(tagId, userId)` resp.
 * `(tagId, groupId)` with an `IS NOT NULL` filter. Postgres failed to find
 * an arbiter index ("there is no unique or exclusion constraint matching
 * the ON CONFLICT specification") so the function was effectively
 * dead-on-arrival for any real call from `tagPermissions.set`. Fixing the
 * conflict target restores the upsert semantics — and the regression test
 * for F-02-004 actually exercises it for the first time.
 */
export async function setTagPermission(
	db: DbOrTx,
	teamId: string,
	data: z.infer<typeof setTagPermissionSchema>
): Promise<void> {
	const values = {
		tagId: data.tagId,
		teamId,
		permission: data.permission,
		userId: data.userId ?? null,
		groupId: data.groupId ?? null,
		updatedAt: new Date(),
	};

	if (data.userId) {
		await db
			.insert(tagPermissions)
			.values(values)
			.onConflictDoUpdate({
				target: [tagPermissions.tagId, tagPermissions.userId],
				targetWhere: isNotNull(tagPermissions.userId),
				set: { permission: data.permission, updatedAt: new Date() },
			});
	} else {
		await db
			.insert(tagPermissions)
			.values(values)
			.onConflictDoUpdate({
				target: [tagPermissions.tagId, tagPermissions.groupId],
				targetWhere: isNotNull(tagPermissions.groupId),
				set: { permission: data.permission, updatedAt: new Date() },
			});
	}
}

/**
 * Discriminated-union input for `removeTagPermission` (closes F-02-014).
 *
 * Pre-fix the parameter type was `z.infer<typeof removeTagPermissionSchema>`
 * which TypeScript widened to `{ tagId: string; userId?: string; groupId?: string }`
 * — Zod's `.refine` xor-check is a runtime constraint that the type system
 * cannot see. Internal callers (tests, MCP, future migrations) that bypass
 * the schema parsing could pass `{ tagId }` alone and silently get `false`,
 * masking the bug. The explicit union forces compile-time exclusivity and
 * the runtime throw guards against `as any`-casts.
 */
export type RemoveTagPermissionInput =
	| { tagId: string; userId: string; groupId?: never }
	| { tagId: string; userId?: never; groupId: string };

/**
 * Narrows the wider Zod-parsed shape (refine-based xor) into the discriminated
 * union accepted by `removeTagPermission`. Throws when the runtime invariant
 * is violated, which can only happen if a caller bypasses the schema or
 * mutates the parsed object before forwarding.
 */
export function toRemoveTagPermissionInput(
	data: z.infer<typeof removeTagPermissionSchema>
): RemoveTagPermissionInput {
	if (data.userId !== undefined && data.groupId === undefined) {
		return { tagId: data.tagId, userId: data.userId };
	}
	if (data.groupId !== undefined && data.userId === undefined) {
		return { tagId: data.tagId, groupId: data.groupId };
	}
	throw new Error('toRemoveTagPermissionInput: exactly one of userId or groupId must be set');
}

/**
 * Removes an ACL entry for a user or group on a tag.
 *
 * @throws {Error} when neither userId nor groupId is provided. Pre-fix this
 *   was a silent `return false` — see F-02-014 triage notes.
 */
export async function removeTagPermission(
	db: DbOrTx,
	data: RemoveTagPermissionInput
): Promise<boolean> {
	let result;
	if (data.userId) {
		result = await db
			.delete(tagPermissions)
			.where(
				and(
					eq(tagPermissions.tagId, data.tagId),
					eq(tagPermissions.userId, data.userId),
					isNull(tagPermissions.groupId)
				)
			)
			.returning({ id: tagPermissions.id });
	} else if (data.groupId) {
		result = await db
			.delete(tagPermissions)
			.where(
				and(
					eq(tagPermissions.tagId, data.tagId),
					eq(tagPermissions.groupId, data.groupId),
					isNull(tagPermissions.userId)
				)
			)
			.returning({ id: tagPermissions.id });
	} else {
		throw new Error(
			'removeTagPermission requires exactly one of userId or groupId — got neither'
		);
	}

	return result.length > 0;
}

/**
 * Returns the effective permission level a user has on a specific tag.
 * Checks direct user ACL first, then group ACLs (highest wins).
 * Returns null if no ACL is set (falls back to capability-only check).
 *
 * Closes F-02-004 (P0):
 *   The legacy implementation's group-permission query loaded EVERY ACL row
 *   on the tag (`WHERE tagId = ?`) without any group-membership filter, then
 *   ran a post-fetch filter `permission !== null` (dead code: column is NOT
 *   NULL in the schema) and picked the highest. Result: any user in ANY
 *   group inherited the highest permission anyone had on that tag — a full
 *   ACL bypass. The fix pins the GROUP query to:
 *     - the user's actual group memberships via `inArray(groupId, groupIds)`
 *     - non-NULL groupId (excludes direct-user rows that we already checked)
 *     - NULL userId (defense-in-depth: a tag_permission row should not have
 *       both userId and groupId set, but we belt-and-suspenders the SQL to
 *       prevent any future schema drift from re-opening this hole)
 */
export async function getEffectiveTagPermission(
	db: DbOrTx,
	tagId: string,
	userId: string,
	groupIds: string[]
): Promise<PermissionLevel | null> {
	const [direct] = await db
		.select({ permission: tagPermissions.permission })
		.from(tagPermissions)
		.where(and(eq(tagPermissions.tagId, tagId), eq(tagPermissions.userId, userId)))
		.limit(1);

	if (direct) return direct.permission;

	if (groupIds.length === 0) return null;

	const groupPerms = await db
		.select({ permission: tagPermissions.permission })
		.from(tagPermissions)
		.where(
			and(
				eq(tagPermissions.tagId, tagId),
				inArray(tagPermissions.groupId, groupIds),
				isNull(tagPermissions.userId)
			)
		);

	if (groupPerms.length === 0) return null;

	const rank = (p: PermissionLevel) => (p === 'admin' ? 3 : p === 'read_write' ? 2 : 1);

	const highest = groupPerms.reduce<PermissionLevel>((best, r) => {
		return rank(r.permission) > rank(best) ? r.permission : best;
	}, 'read_only');

	return highest;
}

/**
 * Returns true if a tag has any explicit ACL entries.
 * Used to determine whether capability-only check or ACL check applies.
 */
export async function tagHasAcl(db: DbOrTx, tagId: string): Promise<boolean> {
	const [row] = await db
		.select({ id: tagPermissions.id })
		.from(tagPermissions)
		.where(eq(tagPermissions.tagId, tagId))
		.limit(1);
	return !!row;
}

/** Required permission level for a tag operation. */
export type TagRequiredLevel = 'read' | 'write' | 'admin';

const TAG_LEVEL_RANK: Record<PermissionLevel, number> = {
	read_only: 1,
	read_write: 2,
	admin: 3,
};

const TAG_REQUIRED_RANK: Record<TagRequiredLevel, number> = {
	read: 1,
	write: 2,
	admin: 3,
};

/**
 * Service-Layer Pre-Check for tag mutations / access (ADR 0003 — Strang 1
 * Phase 5, Tag-Welle).
 *
 * Tag access combines two orthogonal axes:
 *   1. The actor's **capability** for the operation (e.g. `tag.use` for
 *      attaching, `tag.manage` for rename/delete). Caps are baseline — a
 *      Viewer without `tag.use` MUST NOT attach a tag, regardless of ACL.
 *   2. The tag's **opt-in ACL** (`tag_permissions` table). If a tag has no
 *      ACL entries (`tagHasAcl === false`), it behaves like a public team
 *      tag and only the capability check applies. If an ACL exists, the
 *      actor's effective permission (direct + group, highest wins) MUST
 *      reach the required level.
 *
 * Bypass: actors holding the `tag.manage_permissions` capability are
 * tag-admins for the whole team and skip the ACL check (still need the
 * operation cap). Mirrors how `settings.team_edit` works for Pkg 02.
 *
 * Pass-cases (returns the loaded tag + ACL flag):
 *   - System admin (cap + ACL bypassed; team-isolation still enforced)
 *   - Cap OK + tag has no ACL
 *   - Cap OK + ACL exists + actor is `tag.manage_permissions` holder
 *   - Cap OK + ACL exists + effective permission ≥ required
 *
 * Throw-cases (`AccessDeniedError`):
 *   - Tag missing or in another team       → NOT_FOUND (no enumeration)
 *   - Capability missing                   → NO_CAPABILITY
 *   - Restricted tag, ACL grant too low    → NO_PERMISSION
 *   - Restricted tag, no ACL grant at all  → NO_PERMISSION
 *
 * @example
 *   await assertTagAccess(db, actor, tagId, 'admin', { capability: 'tag.manage' });
 */
export async function assertTagAccess(
	db: DbOrTx,
	actor: ServiceActor,
	tagId: string,
	requiredLevel: TagRequiredLevel,
	options: { capability?: Capability } = {}
): Promise<{ tag: { id: string; teamId: string }; viaAcl: boolean }> {
	const resource = { kind: 'tag' as const, id: tagId };

	// 1. System admin bypass — still verify the tag exists in the team.
	if (actor.isSystemAdmin) {
		const tag = await loadTagInTeam(db, tagId, actor.teamId);
		if (!tag) throw new AccessDeniedError('NOT_FOUND', resource);
		return { tag, viaAcl: false };
	}

	// 2. Capability gate (if requested) — fail fast before any DB roundtrip.
	if (options.capability && !actor.capabilities.has(options.capability)) {
		throw new AccessDeniedError('NO_CAPABILITY', resource, { capability: options.capability });
	}

	// 3. Tag existence + team isolation.
	const tag = await loadTagInTeam(db, tagId, actor.teamId);
	if (!tag) throw new AccessDeniedError('NOT_FOUND', resource);

	// 4. Restricted tag? If not, cap-only is sufficient.
	const hasAcl = await tagHasAcl(db, tagId);
	if (!hasAcl) return { tag, viaAcl: false };

	// 5. tag.manage_permissions = team-wide tag-admin → ACL bypass.
	if (actor.capabilities.has('tag.manage_permissions')) {
		return { tag, viaAcl: true };
	}

	// 6. Resolve effective permission (direct + group, highest wins).
	const userGroupIds = await getUserGroupIds(db, actor.userId, actor.teamId);
	const effective = await getEffectiveTagPermission(db, tagId, actor.userId, userGroupIds);

	if (effective === null) {
		throw new AccessDeniedError('NO_PERMISSION', resource);
	}

	if (TAG_LEVEL_RANK[effective] < TAG_REQUIRED_RANK[requiredLevel]) {
		throw new AccessDeniedError('NO_PERMISSION', resource);
	}

	return { tag, viaAcl: true };
}

async function loadTagInTeam(
	db: DbOrTx,
	tagId: string,
	teamId: string
): Promise<{ id: string; teamId: string } | null> {
	const [row] = await db
		.select({ id: tags.id, teamId: tags.teamId })
		.from(tags)
		.where(and(eq(tags.id, tagId), eq(tags.teamId, teamId)))
		.limit(1);
	return row ?? null;
}
