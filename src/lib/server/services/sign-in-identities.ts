import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { userIdentities, users } from '#lib/server/db/schema/index.ts';
import { AuthzError } from '#lib/server/errors.ts';
import { userIdentityRepository } from '#lib/server/repositories/userIdentityRepository.ts';
import { logAuditEvent } from './audit';
import { isProtectedOwner } from './member-protection';

/**
 * An admin removes the links between a member's account and its identities at
 * external sign-in providers.
 *
 * Why this exists: an account linked to a provider's subject is opened by that
 * subject alone. When the person gets a new account at the provider (the old
 * one was deleted and recreated, the organisation changed provider), the new
 * subject is refused as `identity_mismatch`, because from the outside that
 * looks exactly like an address handed to someone else. Only a person who
 * knows which of the two it is can decide, so an admin removes the old link
 * and the next sign-in from a trusted address creates a new one.
 */

export type SignInUnlinkDenial = 'not_found' | 'owner_protected';

const DENIAL_MESSAGES: Record<SignInUnlinkDenial, string> = {
	not_found: 'User not found',
	owner_protected: 'The sign-in links of the team owner cannot be removed by another admin.',
};

/** The removal was refused; `reason` is stable for the route and the UI. */
export class SignInUnlinkDeniedError extends AuthzError {
	constructor(readonly reason: SignInUnlinkDenial) {
		super(DENIAL_MESSAGES[reason]);
	}
}

/** Members of a team whose account is linked to at least one external identity. */
export async function listTeamUserIdsWithSignInLink(db: DbOrTx, teamId: string): Promise<string[]> {
	const rows = await db
		.selectDistinct({ userId: userIdentities.userId })
		.from(userIdentities)
		.innerJoin(users, eq(users.id, userIdentities.userId))
		.where(eq(users.teamId, teamId));
	return rows.map((row) => row.userId);
}

export interface UnlinkMemberSignInInput {
	/** The admin removing the links. The caller has checked capability and step-up. */
	actorId: string;
	teamId: string;
	targetUserId: string;
	ipAddress?: string;
}

/**
 * Removes every external sign-in link of a team member. The member keeps the
 * account, its sessions and every other way to sign in.
 *
 * Whoever signs in next through a provider with the member's address becomes
 * linked to the account, so the owner is not reachable this way by another
 * admin. Audited (`user.sign_in_unlinked`) in the same transaction.
 *
 * @returns the number of links removed.
 * @throws {SignInUnlinkDeniedError}
 */
export async function unlinkMemberSignIn(
	db: DbOrTx,
	input: UnlinkMemberSignInInput
): Promise<number> {
	const { actorId, teamId, targetUserId } = input;

	const [target] = await db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.id, targetUserId), eq(users.teamId, teamId)))
		.limit(1);
	if (!target) throw new SignInUnlinkDeniedError('not_found');
	if (target.id !== actorId && (await isProtectedOwner(db, teamId, target.id))) {
		throw new SignInUnlinkDeniedError('owner_protected');
	}

	return db.transaction(async (tx) => {
		const removed = await userIdentityRepository.deleteAllForUser(tx, target.id);
		await logAuditEvent(tx, {
			teamId,
			actorId,
			action: 'user.sign_in_unlinked',
			resourceType: 'user',
			resourceId: target.id,
			severity: 'warning',
			ipAddress: input.ipAddress,
			metadata: { removed },
		});
		return removed;
	});
}
