import { and, eq, isNull } from 'drizzle-orm';
import { users } from '$lib/server/db/schema';
import { findOrCreateUser } from '$lib/server/auth/magic-link';
import { AuthzError } from '$lib/server/errors';
import { logger } from '$lib/server/logger';
import type { DbOrTx } from '$lib/server/db';

/**
 * Raised when an SSO assertion resolves to a user who already belongs to a
 * DIFFERENT team (A3-H-1). Callers map this to
 * `/login?error=account_team_mismatch` and MUST NOT mint a session.
 */
export class CrossTenantAccountError extends AuthzError {}

export interface ProvisionSsoUserInput {
	email: string;
	displayName?: string;
	/**
	 * The SSO provider's team for JIT binding, or `null` for a team-less (global)
	 * login that only find-or-creates the user (no binding, no cross-tenant guard).
	 */
	teamId: string | null;
}

export interface ProvisionedUser {
	id: string;
	locale: string;
}

/**
 * Provisions (find-or-create) a user from an SSO assertion and, for a
 * team-scoped provider, performs JIT team-binding plus the A3-H-1
 * cross-tenant-takeover guard. This is the single home for that
 * security-critical logic so OIDC and SAML cannot drift apart — a divergence
 * there would let a team admin's IdP assert a victim's email and log in AS that
 * cross-tenant user.
 *
 * @throws {CrossTenantAccountError} the email already belongs to another team.
 * @throws {RegistrationDisabledError} (from findOrCreateUser) registration is closed.
 */
export async function provisionSsoUser(
	db: DbOrTx,
	input: ProvisionSsoUserInput
): Promise<ProvisionedUser> {
	const user = await findOrCreateUser(db, input.email, { displayName: input.displayName });

	// Team-less (e.g. global OIDC with no per-team provider): only find-or-create.
	if (input.teamId === null) return user;

	// E2.4 — JIT provisioning: bind a not-yet-assigned user to the SSO team.
	// Guarded on teamId IS NULL so an existing member is never reassigned.
	await db
		.update(users)
		.set({ teamId: input.teamId, updatedAt: new Date() })
		.where(and(eq(users.id, user.id), isNull(users.teamId)));

	// A3-H-1: the bind above is a no-op for a user who already belongs to ANOTHER
	// team — refuse to mint a session for them (email-matched takeover defense).
	const [bound] = await db
		.select({ teamId: users.teamId })
		.from(users)
		.where(eq(users.id, user.id))
		.limit(1);
	if (bound?.teamId !== input.teamId) {
		logger.warn('SSO login refused — email resolves to a different team', {
			teamId: input.teamId,
		});
		throw new CrossTenantAccountError('Account belongs to a different team');
	}

	return user;
}
