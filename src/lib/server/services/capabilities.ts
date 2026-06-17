import { eq, and } from 'drizzle-orm';
import type { DbOrTx } from '../db';
import { groupMemberships, groupCapabilities, groups } from '../db/schema';
import { CAPABILITIES, type Capability } from '../policies/capabilities';

/** O(1) membership set for the F-05-014 runtime validation guard. */
const CAPABILITY_SET: ReadonlySet<string> = new Set(CAPABILITIES);

/** Thrown when a caller tries to assign a capability outside the registry. */
export class UnknownCapability extends Error {
	constructor(public readonly invalid: string[]) {
		super(`Unknown capabilities: ${invalid.join(', ')}`);
		this.name = 'UnknownCapability';
	}
}

/**
 * Thrown when a caller attempts to mutate the capabilities of the system
 * "Admins" group. Mirrors the route-layer guard for callers that bypass
 * the route (scripts, MCP tools, future migrations) — defense in depth.
 *
 * Closes F-02-006: previously the service silently accepted these writes
 * and relied on the route's check, leaving non-route callers unprotected.
 */
export class AdminsGroupProtected extends Error {
	constructor(groupId: string) {
		super(`Cannot modify capabilities of the system Admins group (groupId=${groupId})`);
		this.name = 'AdminsGroupProtected';
	}
}

/**
 * Loads the effective capabilities for a user within a team.
 *
 * Result is the union of all capabilities from all groups the user belongs to.
 * Returns an empty Set for users with no group memberships.
 *
 * This is typically called once per request and cached in `locals`.
 */
export async function loadUserCapabilities(
	db: DbOrTx,
	userId: string,
	teamId: string
): Promise<Set<Capability>> {
	const rows = await db
		.select({ capability: groupCapabilities.capability })
		.from(groupMemberships)
		.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
		.innerJoin(groupCapabilities, eq(groupCapabilities.groupId, groups.id))
		.where(and(eq(groupMemberships.userId, userId), eq(groups.teamId, teamId)));

	return new Set(rows.map((r) => r.capability as Capability));
}

/**
 * Sets the capabilities for a group (bulk replace).
 *
 * The system "Admins" group is protected: any mutation throws
 * `AdminsGroupProtected`. The check is intentionally case-insensitive on
 * `groups.name` to match the route-layer guard (`name.toLowerCase() === 'admins'`)
 * and tolerate manual seed-data tweaks. Non-existent groups fall through to
 * the no-op DELETE/INSERT path; callers can detect that via a follow-up
 * `getGroupCapabilities` if needed.
 */
export async function setGroupCapabilities(
	db: DbOrTx,
	groupId: string,
	capabilities: Capability[]
): Promise<void> {
	// F-05-014: reject unknown capabilities at the app boundary (the column is
	// typed but route input arrives as cast form data) — a clear error instead of
	// a raw DB CHECK violation, and defense-in-depth for non-route callers.
	const unknown = capabilities.filter((c) => !CAPABILITY_SET.has(c));
	if (unknown.length > 0) throw new UnknownCapability(unknown);

	const [group] = await db
		.select({ isSystem: groups.isSystem, name: groups.name })
		.from(groups)
		.where(eq(groups.id, groupId))
		.limit(1);

	if (group?.isSystem && group.name.toLowerCase() === 'admins') {
		throw new AdminsGroupProtected(groupId);
	}

	await db.transaction(async (tx) => {
		await tx.delete(groupCapabilities).where(eq(groupCapabilities.groupId, groupId));
		if (capabilities.length > 0) {
			await tx
				.insert(groupCapabilities)
				.values(capabilities.map((capability) => ({ groupId, capability })));
		}
	});
}

/**
 * Returns the capabilities currently assigned to a group.
 */
export async function getGroupCapabilities(db: DbOrTx, groupId: string): Promise<Capability[]> {
	const rows = await db
		.select({ capability: groupCapabilities.capability })
		.from(groupCapabilities)
		.where(eq(groupCapabilities.groupId, groupId));
	return rows.map((r) => r.capability as Capability);
}
