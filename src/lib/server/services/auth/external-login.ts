import { eq } from 'drizzle-orm';
import { users } from '$lib/server/db/schema';
import { findOrCreateUser } from '$lib/server/auth/magic-link';
import type { ExternalIdentity } from '$lib/server/auth/oidc-claims';
import { userRepository } from '$lib/server/repositories/userRepository';
import { userIdentityRepository } from '$lib/server/repositories/userIdentityRepository';
import { AuthzError } from '$lib/server/errors';
import { logger } from '$lib/server/logger';
import { normalizeEmail } from '$lib/server/utils/normalize-email';
import type { DbOrTx } from '$lib/server/db';

/**
 * Raised when an SSO assertion resolves to a user who already belongs to a
 * DIFFERENT team (A3-H-1). Callers map this to
 * `/login?error=account_team_mismatch` and MUST NOT mint a session.
 */
export class CrossTenantAccountError extends AuthzError {}

/**
 * The provider's identity cannot be tied to an account. Callers map `code` to
 * `/login?error=<code>` and MUST NOT mint a session.
 *
 *  - `oauth_email_unverified`: no link exists yet and the provider does not
 *    vouch for the address, so the address may not pick an account.
 *  - `identity_mismatch`: the account behind this address is already linked to
 *    another identity at the same provider. That is what a reassigned address
 *    looks like, so it is refused until an admin removes the old link.
 */
export class ExternalLoginError extends AuthzError {
	constructor(readonly code: 'oauth_email_unverified' | 'identity_mismatch') {
		super(`External sign-in refused: ${code}`);
	}
}

/** Trust anchor of a sign-in: which provider vouches for the subject. */
export const issuerKeys = {
	google: (): string => 'google',
	/** The instance-wide OIDC provider from the environment. */
	envOidc: (issuer: string): string => `oidc-env:${issuer.trim().replace(/\/$/, '')}`,
	/** A team's own OIDC or SAML provider. */
	teamProvider: (providerId: string): string => `idp:${providerId}`,
};

/**
 * Whether the address a provider reports may pick or create an account when no
 * link exists yet.
 *
 * Google states the verification per account, so it is required. A generic
 * OIDC provider was chosen by the operator or a team admin, and many (Microsoft
 * Entra ID among them) do not send the claim at all, so only an explicit
 * `false` is refused.
 */
export const emailTrust = {
	google: (identity: ExternalIdentity): boolean => identity.emailVerified === true,
	oidc: (identity: ExternalIdentity): boolean => identity.emailVerified !== false,
};

export interface ExternalLoginInput {
	issuerKey: string;
	identity: ExternalIdentity;
	/** See {@link emailTrust}. A signed SAML assertion passes `true`. */
	emailTrusted: boolean;
	/**
	 * The provider's team for JIT binding, or `null` for an instance-wide
	 * provider that only resolves the account (no binding, no cross-team guard).
	 */
	teamId: string | null;
}

export interface ProvisionedUser {
	id: string;
	locale: string;
}

/**
 * Resolves the account for a sign-in through an external provider. This is the
 * single home for that decision, so Google, OIDC and SAML cannot drift apart.
 *
 *  1. An account linked to `(issuerKey, subject)` is that account. The address
 *     in the assertion is not consulted and nothing is rewritten.
 *  2. Otherwise a trusted address picks the account (or creates one, where
 *     registration allows it), and the link is recorded. From then on rule 1
 *     applies, so a later change of the address at the provider, or the address
 *     being handed to someone else, no longer reaches this account.
 *  3. For a team's provider the account is bound to the team, and an account of
 *     another team is refused (A3-H-1).
 *
 * @throws {ExternalLoginError} the identity cannot be tied to an account.
 * @throws {CrossTenantAccountError} the account belongs to another team.
 * @throws {RegistrationDisabledError} (from findOrCreateUser) no account exists
 *         and registration is closed.
 */
export async function resolveExternalLogin(
	db: DbOrTx,
	input: ExternalLoginInput
): Promise<ProvisionedUser> {
	return db.transaction(async (tx) => {
		const user = (await findLinkedUser(tx, input)) ?? (await linkByEmail(tx, input));
		if (input.teamId !== null) await bindToTeam(tx, user.id, input.teamId);
		return user;
	});
}

async function findLinkedUser(
	db: DbOrTx,
	input: ExternalLoginInput
): Promise<ProvisionedUser | null> {
	const link = await userIdentityRepository.findBySubject(
		db,
		input.issuerKey,
		input.identity.subject
	);
	if (!link) return null;
	const [user] = await db
		.select({ id: users.id, locale: users.locale })
		.from(users)
		.where(eq(users.id, link.userId))
		.limit(1);
	if (!user) return null;
	await userIdentityRepository.touch(db, link.id);
	return user;
}

async function linkByEmail(db: DbOrTx, input: ExternalLoginInput): Promise<ProvisionedUser> {
	const { issuerKey, identity } = input;
	if (!identity.email || !input.emailTrusted) {
		throw new ExternalLoginError('oauth_email_unverified');
	}
	const email = normalizeEmail(identity.email);

	const [existing] = await userRepository.findByEmail(db, email);
	if (existing && (await userIdentityRepository.findByUser(db, issuerKey, existing.id))) {
		logger.warn('External sign-in refused: account is linked to another identity', {
			userId: existing.id,
		});
		throw new ExternalLoginError('identity_mismatch');
	}

	const user = existing ?? (await findOrCreateUser(db, email, { displayName: identity.name }));
	const linked = await userIdentityRepository.link(db, {
		userId: user.id,
		issuerKey,
		subject: identity.subject,
		emailAtLink: email,
	});
	if (!linked) {
		// Lost a race against a parallel first sign-in. The same person signing in
		// twice ends up with the same link; anything else is a mismatch.
		const winner = await userIdentityRepository.findBySubject(db, issuerKey, identity.subject);
		if (winner?.userId !== user.id) throw new ExternalLoginError('identity_mismatch');
	}
	return user;
}

async function bindToTeam(db: DbOrTx, userId: string, teamId: string): Promise<void> {
	// E2.4 — JIT provisioning: bind a not-yet-assigned user to the SSO team
	// (guarded on teamId IS NULL inside the repository so a member is never reassigned).
	await userRepository.attachToTeam(db, userId, teamId);

	// A3-H-1: the bind above is a no-op for a user who already belongs to ANOTHER
	// team — refuse to mint a session for them (email-matched takeover defense).
	const [bound] = await db
		.select({ teamId: users.teamId })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (bound?.teamId !== teamId) {
		logger.warn('SSO login refused — account resolves to a different team', { teamId });
		throw new CrossTenantAccountError('Account belongs to a different team');
	}
}
