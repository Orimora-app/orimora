import { eq } from 'drizzle-orm';
import { DomainError } from '../errors';
import { teams } from '../db/schema';
import type { DbOrTx } from '../db';

/**
 * OWN-2/OWN-3: thrown when an operation would neutralise (suspend, demote,
 * remove or delete) the team's protected owner. The owner can only change via
 * an explicit ownership transfer (`services/team-ownership.ts`).
 */
export class OwnerProtectedError extends DomainError {
	constructor() {
		super('The team owner cannot be removed. Transfer ownership first.');
	}
}

/**
 * Single source of truth for "who is the protected owner of this team".
 * Returns the owner's user id, or null if unset (legacy teams pre-backfill).
 */
export async function getTeamOwnerId(db: DbOrTx, teamId: string): Promise<string | null> {
	const [row] = await db
		.select({ ownerUserId: teams.ownerUserId })
		.from(teams)
		.where(eq(teams.id, teamId))
		.limit(1);
	return row?.ownerUserId ?? null;
}

/** True when `userId` is the protected owner of `teamId`. */
export async function isProtectedOwner(
	db: DbOrTx,
	teamId: string,
	userId: string
): Promise<boolean> {
	return (await getTeamOwnerId(db, teamId)) === userId;
}

/**
 * Throws {@link OwnerProtectedError} if `targetUserId` is the team's protected
 * owner. The one guard every neutralisation path runs (suspend / demote /
 * delete). Because SCIM deprovisioning routes through `suspendUser`, enforcing
 * at the service layer covers UI, API and SCIM with a single check (DRY).
 */
export async function assertNotProtectedOwner(
	db: DbOrTx,
	teamId: string,
	targetUserId: string
): Promise<void> {
	if (await isProtectedOwner(db, teamId, targetUserId)) {
		throw new OwnerProtectedError();
	}
}
