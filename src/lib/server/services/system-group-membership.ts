import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { groupMemberships, groups } from '#lib/server/db/schema/index.ts';
import type { SystemGroupName } from '#lib/server/policies/capabilities.ts';

/**
 * Puts a team member who is in no group of the team into a system group.
 *
 * Rights come from group memberships alone. An account that joins a team
 * without one can do nothing until `bootstrapSystemGroups` repairs it at the
 * next server start, so every path that adds someone to a team calls this in
 * the same transaction. A member who already has a group is left alone.
 *
 * @returns true when a membership was added.
 */
export async function ensureGroupMembership(
	db: DbOrTx,
	input: { teamId: string; userId: string; defaultGroup: SystemGroupName }
): Promise<boolean> {
	const [existing] = await db
		.select({ groupId: groupMemberships.groupId })
		.from(groupMemberships)
		.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
		.where(and(eq(groupMemberships.userId, input.userId), eq(groups.teamId, input.teamId)))
		.limit(1);
	if (existing) return false;

	const [systemGroup] = await db
		.select({ id: groups.id })
		.from(groups)
		.where(
			and(
				eq(groups.teamId, input.teamId),
				eq(groups.name, input.defaultGroup),
				eq(groups.isSystem, true)
			)
		)
		.limit(1);
	if (!systemGroup) {
		throw new Error(`System group ${input.defaultGroup} is missing for the team`);
	}
	await db
		.insert(groupMemberships)
		.values({ groupId: systemGroup.id, userId: input.userId })
		.onConflictDoNothing();
	return true;
}
