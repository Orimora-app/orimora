import { eq, and, count, countDistinct, inArray, not, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstRowOrThrow, type DbOrTx } from '../db';
import { groups, groupMemberships, groupCapabilities, users } from '../db/schema';
import { SYSTEM_GROUP_NAMES, type SystemGroupName } from '../policies/capabilities';
import { isProtectedOwner } from './member-protection';

const ADMIN_CAPABILITY = 'settings.team_edit' as const;

export const createGroupSchema = z.object({
	name: z.string().min(1).max(100),
	description: z.string().max(500).optional(),
	color: z
		.string()
		.regex(/^#[0-9a-fA-F]{6}$/)
		.optional(),
});

export const updateGroupSchema = z.object({
	id: z.string().uuid(),
	name: z.string().min(1).max(100).optional(),
	description: z.string().max(500).optional().nullable(),
	color: z
		.string()
		.regex(/^#[0-9a-fA-F]{6}$/)
		.optional()
		.nullable(),
});

export async function listGroups(db: DbOrTx, teamId: string) {
	return db.select().from(groups).where(eq(groups.teamId, teamId)).orderBy(groups.name);
}

export async function listGroupsWithMemberCount(db: DbOrTx, teamId: string) {
	const rows = await db
		.select({
			id: groups.id,
			name: groups.name,
			description: groups.description,
			color: groups.color,
			isSystem: groups.isSystem,
			createdAt: groups.createdAt,
			memberCount: count(groupMemberships.userId),
		})
		.from(groups)
		.leftJoin(groupMemberships, eq(groups.id, groupMemberships.groupId))
		.where(eq(groups.teamId, teamId))
		.groupBy(groups.id)
		.orderBy(groups.name);
	return rows;
}

export async function findGroup(db: DbOrTx, groupId: string, teamId: string) {
	const [row] = await db
		.select()
		.from(groups)
		.where(and(eq(groups.id, groupId), eq(groups.teamId, teamId)))
		.limit(1);
	return row ?? null;
}

export async function createGroup(
	db: DbOrTx,
	teamId: string,
	createdById: string,
	input: { name: string; description?: string; color?: string }
) {
	const row = firstRowOrThrow(
		await db
			.insert(groups)
			.values({ teamId, createdById, ...input })
			.returning(),
		'createGroup'
	);
	return row;
}

export async function updateGroup(
	db: DbOrTx,
	groupId: string,
	teamId: string,
	patch: { name?: string; description?: string | null; color?: string | null }
) {
	const [row] = await db
		.update(groups)
		.set({ ...patch, updatedAt: new Date() })
		.where(and(eq(groups.id, groupId), eq(groups.teamId, teamId)))
		.returning();
	return row ?? null;
}

/**
 * Deletes a non-system group. System groups cannot be deleted.
 * Returns false if the group does not exist, is a system group, or belongs to a different team.
 */
export async function deleteGroup(db: DbOrTx, groupId: string, teamId: string): Promise<boolean> {
	const [existing] = await db
		.select({ isSystem: groups.isSystem })
		.from(groups)
		.where(and(eq(groups.id, groupId), eq(groups.teamId, teamId)))
		.limit(1);

	if (!existing || existing.isSystem) return false;

	const result = await db
		.delete(groups)
		.where(and(eq(groups.id, groupId), eq(groups.teamId, teamId)))
		.returning({ id: groups.id });
	return result.length > 0;
}

export async function listGroupMembers(db: DbOrTx, groupId: string) {
	// F6 (audit 2026-06-01): constrain members to the group's own team so a stale
	// or foreign membership row can never serialize another tenant's name/email.
	return db
		.select({
			userId: groupMemberships.userId,
			userName: users.name,
			userEmail: users.email,
			joinedAt: groupMemberships.createdAt,
		})
		.from(groupMemberships)
		.innerJoin(users, eq(groupMemberships.userId, users.id))
		.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
		.where(and(eq(groupMemberships.groupId, groupId), eq(users.teamId, groups.teamId)))
		.orderBy(users.name);
}

/**
 * Adds a user to a group — but ONLY if the user belongs to the group's team.
 * F6 (audit 2026-06-01): an INSERT…SELECT team-consistency guard so a SCIM client
 * for team A cannot inject a foreign/arbitrary user UUID (from `members[].value`)
 * into one of team A's groups. A non-matching user is silently dropped (no-op),
 * which is the safe SCIM behaviour. Callers that pre-verify the team (admin UI)
 * are unaffected.
 */
export async function addGroupMember(db: DbOrTx, groupId: string, userId: string): Promise<void> {
	await db.execute(sql`
		INSERT INTO group_memberships (group_id, user_id)
		SELECT ${groupId}::uuid, ${userId}::uuid
		WHERE EXISTS (
			SELECT 1 FROM groups g JOIN users u ON u.team_id = g.team_id
			WHERE g.id = ${groupId}::uuid AND u.id = ${userId}::uuid
		)
		ON CONFLICT DO NOTHING
	`);
}

/**
 * A3-H-6: capabilities that confer admin-equivalent / privilege-escalating
 * power. Membership in a group carrying any of these must be gated by CAPABILITY
 * (group.manage + step-up interactively, refusal via SCIM) — not by the group's
 * name. A custom group carrying e.g. group.manage is as dangerous as the system
 * Admins group, but the old name-based F2 guard missed it.
 */
const PRIVILEGED_CAPABILITIES: ReadonlySet<string> = new Set([
	'group.manage',
	'member.manage_groups',
	'member.suspend',
]);
const PRIVILEGED_CAPABILITY_PREFIXES = ['settings.', 'developer.'] as const;

function isPrivilegedCapability(cap: string): boolean {
	return (
		PRIVILEGED_CAPABILITIES.has(cap) ||
		PRIVILEGED_CAPABILITY_PREFIXES.some((p) => cap.startsWith(p))
	);
}

/**
 * True if the group grants any admin-equivalent capability. Used by the
 * interactive and SCIM member-add paths to gate privileged grants.
 */
export async function groupCarriesPrivilegedCapability(
	db: DbOrTx,
	groupId: string
): Promise<boolean> {
	const rows = await db
		.select({ capability: groupCapabilities.capability })
		.from(groupCapabilities)
		.where(eq(groupCapabilities.groupId, groupId));
	return rows.some((r) => isPrivilegedCapability(r.capability));
}

/**
 * Removes a member from a group.
 *
 * Self-lockout protection (F-02-007): the previous heuristic only blocked
 * removals from **system** groups holding the `settings.team_edit`
 * capability. That left two gaps:
 *   1. If `settings.team_edit` was reassigned away from the system Admins
 *      group (still possible at the DB level prior to F-02-006), the
 *      protection silently disappeared.
 *   2. Custom (non-system) groups that grant `settings.team_edit` were not
 *      protected at all — admins could lock the team out by removing the
 *      last member of e.g. a "Super-Admins" custom group.
 *
 * The new check is identity-agnostic and asks the only question that
 * matters: "Would the team retain at least one user with the
 * `settings.team_edit` capability after this removal?". The query counts
 * distinct users in the team that hold the admin capability via *any*
 * group, excluding the membership we are about to delete.
 */
/**
 * Counts distinct users in the team that can edit team settings (i.e.
 * hold the `settings.team_edit` capability through any group). This is
 * the canonical "admin count" for self-lockout guards — see
 * {@link removeGroupMember} and `/api/users.updateRole`.
 *
 * Closes F-03-019: prior to this helper the route layer counted
 * `users.isSystemAdmin === true` while the service layer counted
 * `settings.team_edit` cap holders. Two heuristics, divergent results:
 * a user with `isSystemAdmin=false` but in a custom Admin-Group would
 * count as 0 in one path and 1 in the other. The cap-based check is
 * the true source of authority (caps drive `can()`); `isSystemAdmin`
 * is a backstop flag for the seed/recovery user.
 *
 * `excludeMembership` lets the caller subtract one (userId, groupId)
 * pair from the count — useful when the check runs *before* a delete
 * to answer "will at least one admin remain?". When omitted, returns
 * the current admin count as-is.
 *
 * Cross-team isolation: both `users.team_id` and `groups.team_id` are
 * pinned to the provided `teamId`. A cross-team membership row (if it
 * ever existed under a schema bug) would not leak into the count.
 */
export async function countTeamAdmins(
	db: DbOrTx,
	teamId: string,
	options: {
		excludeMembership?: { userId: string; groupId: string };
		/** A3-M-10: subtract a whole user (all their memberships) — used by the
		 * suspend / deactivate last-admin guard to ask "will an admin remain?". */
		excludeUserId?: string;
	} = {}
): Promise<number> {
	const exclude = options.excludeMembership;

	const excludeRemovedMembership = exclude
		? or(
				not(eq(groupMemberships.userId, exclude.userId)),
				not(eq(groupMemberships.groupId, exclude.groupId))
			)
		: undefined;

	const whereParts = [
		eq(groups.teamId, teamId),
		eq(users.teamId, teamId),
		eq(groupCapabilities.capability, ADMIN_CAPABILITY),
	];
	if (excludeRemovedMembership) whereParts.push(excludeRemovedMembership);
	if (options.excludeUserId) whereParts.push(not(eq(users.id, options.excludeUserId)));

	const [row] = await db
		.select({ adminCount: countDistinct(users.id) })
		.from(users)
		.innerJoin(groupMemberships, eq(groupMemberships.userId, users.id))
		.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
		.innerJoin(groupCapabilities, eq(groupCapabilities.groupId, groups.id))
		.where(and(...whereParts));

	return row?.adminCount ?? 0;
}

export async function removeGroupMember(
	db: DbOrTx,
	groupId: string,
	userId: string,
	teamId: string
): Promise<{ success: boolean; reason?: 'not_found' | 'last_admin' | 'owner_protected' }> {
	const [groupRow] = await db
		.select({ id: groups.id })
		.from(groups)
		.where(and(eq(groups.id, groupId), eq(groups.teamId, teamId)))
		.limit(1);

	if (!groupRow) return { success: false, reason: 'not_found' };

	// Skip the (relatively expensive) admin-count query for groups that do
	// not grant the admin capability at all — most removals fall here.
	const [adminCap] = await db
		.select({ capability: groupCapabilities.capability })
		.from(groupCapabilities)
		.where(
			and(
				eq(groupCapabilities.groupId, groupId),
				eq(groupCapabilities.capability, ADMIN_CAPABILITY)
			)
		)
		.limit(1);

	if (adminCap) {
		// OWN-3: the protected owner cannot be stripped of an admin-granting group.
		if (await isProtectedOwner(db, teamId, userId)) {
			return { success: false, reason: 'owner_protected' };
		}
		const remaining = await countTeamAdmins(db, teamId, {
			excludeMembership: { userId, groupId },
		});
		if (remaining < 1) {
			return { success: false, reason: 'last_admin' };
		}
	}

	const result = await db
		.delete(groupMemberships)
		.where(and(eq(groupMemberships.groupId, groupId), eq(groupMemberships.userId, userId)))
		.returning({ groupId: groupMemberships.groupId });

	return { success: result.length > 0 };
}

/**
 * Returns all group IDs a user belongs to within a team.
 */
export async function getUserGroupIds(
	db: DbOrTx,
	userId: string,
	teamId: string
): Promise<string[]> {
	const rows = await db
		.select({ groupId: groupMemberships.groupId })
		.from(groupMemberships)
		.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
		.where(and(eq(groupMemberships.userId, userId), eq(groups.teamId, teamId)));
	return rows.map((r) => r.groupId);
}

/**
 * Returns all groups a user belongs to within a team, with their capabilities.
 */
export async function getUserGroupsWithCapabilities(db: DbOrTx, userId: string, teamId: string) {
	return db
		.select({
			groupId: groups.id,
			groupName: groups.name,
			groupColor: groups.color,
			capability: groupCapabilities.capability,
		})
		.from(groupMemberships)
		.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
		.leftJoin(groupCapabilities, eq(groupCapabilities.groupId, groups.id))
		.where(and(eq(groupMemberships.userId, userId), eq(groups.teamId, teamId)));
}

/**
 * ADR 0004 / F-03-018 — Replaces a user's *system*-group membership with a
 * single new one. This is the cap-precise replacement for the legacy
 * `updateUserRole` flow which mutated the deprecated `users.role` column.
 *
 * Behaviour:
 *  - **System groups only**: the user's memberships in `Admins`/`Editors`/
 *    `Members`/`Viewers` for this team are replaced with exactly one row
 *    pointing at `targetSystemGroupName`. Custom-group memberships and
 *    `users.isSystemAdmin` are deliberately untouched — capabilities are
 *    additive in this codebase and overriding them would silently revoke
 *    org-specific access rules.
 *  - **Idempotent**: if the user is already in (only) the target system
 *    group, no writes happen.
 *  - **Last-admin protection** (F-02-007 + F-03-019 invariant): when the
 *    move would strip the user of the system-`Admins` membership and
 *    they hold no other admin-cap-granting group, `countTeamAdmins`
 *    must still report ≥ 1 admin remaining. The check uses the shared
 *    helper, so cross-cap-source consistency is guaranteed (covers
 *    custom Admin-groups too).
 *  - **Transactional**: DELETE + INSERT run inside a single Drizzle
 *    transaction; aborts on any error → DB stays consistent.
 *  - **Cross-team isolation**: both the user and the target group are
 *    looked up scoped to `teamId`. A cross-team UUID returns
 *    `'user_not_found'` / `'group_not_found'`, never silently writes.
 *
 * Returns a discriminated result so the route can map cleanly to HTTP
 * status (404 / 422 / 403 / 200) without `throw`/`catch` ceremony.
 */
export type UpdateUserSystemGroupResult =
	| {
			success: true;
			user: { id: string; teamId: string; systemGroup: SystemGroupName };
	  }
	| {
			success: false;
			reason: 'user_not_found' | 'group_not_found' | 'last_admin' | 'owner_protected';
	  };

export async function updateUserSystemGroup(
	db: DbOrTx,
	userId: string,
	teamId: string,
	targetSystemGroupName: SystemGroupName
): Promise<UpdateUserSystemGroupResult> {
	const [userRow] = await db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.id, userId), eq(users.teamId, teamId)))
		.limit(1);
	if (!userRow) return { success: false, reason: 'user_not_found' };

	const systemGroupRows = await db
		.select({ id: groups.id, name: groups.name })
		.from(groups)
		.where(
			and(
				eq(groups.teamId, teamId),
				eq(groups.isSystem, true),
				inArray(groups.name, SYSTEM_GROUP_NAMES as unknown as string[])
			)
		);
	const targetGroup = systemGroupRows.find((g) => g.name === targetSystemGroupName);
	if (!targetGroup) return { success: false, reason: 'group_not_found' };

	const systemGroupIds = systemGroupRows.map((g) => g.id);

	const currentSystemMemberships = await db
		.select({ groupId: groupMemberships.groupId })
		.from(groupMemberships)
		.where(
			and(
				eq(groupMemberships.userId, userId),
				inArray(groupMemberships.groupId, systemGroupIds)
			)
		);
	const currentSystemGroupIds = currentSystemMemberships.map((m) => m.groupId);

	// Idempotent fast-path: user is already in exactly the target group.
	if (currentSystemGroupIds.length === 1 && currentSystemGroupIds[0] === targetGroup.id) {
		return {
			success: true,
			user: { id: userId, teamId, systemGroup: targetSystemGroupName },
		};
	}

	// Last-admin guard. Only fires when the move removes the user from
	// the system `Admins` group (the only system group granting
	// `settings.team_edit`). Custom Admin-groups are auto-handled by
	// `countTeamAdmins` — if the user retains admin-cap via a custom
	// group, the count stays ≥ 1 and the move proceeds.
	const adminsGroup = systemGroupRows.find((g) => g.name === 'Admins');
	const isCurrentlyInAdmins =
		adminsGroup !== undefined && currentSystemGroupIds.includes(adminsGroup.id);
	const willLeaveAdmins = isCurrentlyInAdmins && targetSystemGroupName !== 'Admins';

	if (willLeaveAdmins && adminsGroup) {
		// OWN-3: the protected owner can never be demoted out of the Admins group.
		if (await isProtectedOwner(db, teamId, userId)) {
			return { success: false, reason: 'owner_protected' };
		}
		const remaining = await countTeamAdmins(db, teamId, {
			excludeMembership: { userId, groupId: adminsGroup.id },
		});
		if (remaining < 1) {
			return { success: false, reason: 'last_admin' };
		}
	}

	await db.transaction(async (tx) => {
		if (currentSystemGroupIds.length > 0) {
			await tx
				.delete(groupMemberships)
				.where(
					and(
						eq(groupMemberships.userId, userId),
						inArray(groupMemberships.groupId, currentSystemGroupIds)
					)
				);
		}
		await tx
			.insert(groupMemberships)
			.values({ groupId: targetGroup.id, userId })
			.onConflictDoNothing();
	});

	return {
		success: true,
		user: { id: userId, teamId, systemGroup: targetSystemGroupName },
	};
}

/**
 * F-03-018 helper — maps the legacy `'admin' | 'member' | 'viewer'` role
 * enum (used by `/api/users.updateRole`, the invite flow, and the
 * Members UI) to its system-group equivalent. The mapping is the same
 * one `bootstrapSystemGroups` uses for migration — keeping both call
 * sites pointing at the same constant ensures we cannot drift while
 * the legacy enum lives.
 */
export const LEGACY_ROLE_TO_SYSTEM_GROUP: Record<'admin' | 'member' | 'viewer', SystemGroupName> = {
	admin: 'Admins',
	member: 'Members',
	viewer: 'Viewers',
};
