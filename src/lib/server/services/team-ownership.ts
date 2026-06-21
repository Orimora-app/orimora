import { and, count, eq } from 'drizzle-orm';
import { users, groups, groupMemberships, groupCapabilities } from '../db/schema';
import type { DbOrTx } from '../db';
import { teamRepository } from '../repositories/teamRepository';
import { userRepository } from '../repositories/userRepository';
import { getTeamOwnerId } from './member-protection';
import { logger } from '../logger';

const ADMIN_CAPABILITY = 'settings.team_edit' as const;

export interface TransferOwnershipSuccess {
	previousOwnerId: string;
	newOwnerId: string;
	teamId: string;
}

/**
 * OWN-3: does a specific user hold admin standing in the team — the
 * `settings.team_edit` capability via any group, OR the `isSystemAdmin` flag?
 * Lives here because ownership transfer is its only consumer.
 */
async function isTeamAdmin(db: DbOrTx, teamId: string, userId: string): Promise<boolean> {
	const [u] = await db
		.select({ isSystemAdmin: users.isSystemAdmin })
		.from(users)
		.where(and(eq(users.id, userId), eq(users.teamId, teamId)))
		.limit(1);
	if (!u) return false;
	if (u.isSystemAdmin) return true;
	const [row] = await db
		.select({ n: count() })
		.from(groupMemberships)
		.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
		.innerJoin(groupCapabilities, eq(groupCapabilities.groupId, groups.id))
		.where(
			and(
				eq(groupMemberships.userId, userId),
				eq(groups.teamId, teamId),
				eq(groupCapabilities.capability, ADMIN_CAPABILITY)
			)
		);
	return (row?.n ?? 0) > 0;
}

/**
 * OWN: transfers team ownership from the current owner to another admin.
 *
 * The ONLY in-app way to change `teams.ownerUserId`. By design only the current
 * owner can do it (the route adds step-up) — a lost/compromised owner is
 * recovered via an ops/DB runbook, not an in-app takeover, so a second
 * (legacy) system admin can't grab ownership and re-open the OWN-2 vector.
 *
 * Atomic: re-points `ownerUserId` and guarantees the new owner is a system
 * admin (lockout-proof). The previous owner stays an admin (now removable).
 */
export async function transferTeamOwnership(
	db: DbOrTx,
	args: { actorId: string; teamId: string; newOwnerUserId: string }
): Promise<TransferOwnershipSuccess | { error: string }> {
	const { actorId, teamId, newOwnerUserId } = args;

	return db.transaction(async (tx) => {
		const ownerId = await getTeamOwnerId(tx, teamId);
		if (!ownerId || ownerId !== actorId) {
			return { error: 'Only the current team owner can transfer ownership.' };
		}
		if (newOwnerUserId === ownerId) {
			return { error: 'This member is already the owner.' };
		}

		const [target] = await tx
			.select({
				id: users.id,
				suspendedAt: users.suspendedAt,
				isSystemAdmin: users.isSystemAdmin,
			})
			.from(users)
			.where(and(eq(users.id, newOwnerUserId), eq(users.teamId, teamId)))
			.limit(1);
		if (!target) return { error: 'Member not found in this team.' };
		if (target.suspendedAt)
			return { error: 'Cannot transfer ownership to a suspended member.' };
		if (!(await isTeamAdmin(tx, teamId, newOwnerUserId))) {
			return { error: 'Ownership can only be transferred to an administrator.' };
		}

		await teamRepository.update(tx, teamId, { ownerUserId: newOwnerUserId });
		// Anchor the new owner as a lockout-proof system admin if they weren't already.
		if (!target.isSystemAdmin) {
			await userRepository.update(
				tx,
				{ id: newOwnerUserId, teamId },
				{ isSystemAdmin: true }
			);
		}

		logger.info('Team ownership transferred', {
			teamId,
			previousOwnerId: ownerId,
			newOwnerId: newOwnerUserId,
		});
		return { previousOwnerId: ownerId, newOwnerId: newOwnerUserId, teamId };
	});
}
