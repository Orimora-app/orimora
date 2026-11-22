import type { DbOrTx } from '../db';
import { users } from '../db/schema';
import { config } from '../config';
import { DomainError } from '../errors';
import { userRepository } from '../repositories/userRepository';
import { normalizeEmail } from '../utils/normalize-email';

/**
 * Who may create an account.
 *
 * Two rules live here so that no path that inserts a user can skip them:
 *
 *  - **Closed registration** (`ALLOW_REGISTRATION=false`, the default): once
 *    accounts exist, self-service sign-in does not create new ones.
 *  - **The first account** (design: audit/2026-11-22-mfa-recovery-erstkonto-design.md,
 *    B2). While no account exists, whoever gets in first becomes the owner. So
 *    the first account is bound to something only the operator controls: the
 *    address in `INITIAL_ADMIN_EMAIL`, or, without that variable, a link issued
 *    from a shell inside the container (`scripts/login-link.mjs`, which applies
 *    the same rule). `ALLOW_REGISTRATION` does not relax this.
 */

/**
 * Thrown when a new user tries to register but registration is disabled.
 * Callers should catch this to show a user-friendly message.
 */
export class RegistrationDisabledError extends DomainError {
	constructor(message = 'Registration is currently disabled') {
		super(message);
	}
}

/**
 * Thrown when an account would be the first one on the instance and the
 * first-account rule does not allow it. Extends
 * {@link RegistrationDisabledError} so a caller that only knows the older
 * error still refuses instead of failing open. The message never names the
 * expected address.
 */
export class FirstAccountRestrictedError extends RegistrationDisabledError {
	constructor(readonly reason: 'operator_only' | 'named_address') {
		super('The first account on this instance can only be created by its operator');
	}
}

/**
 * The `/login?error=` code for a refused account creation, so every sign-in
 * callback lands on the explanation that fits.
 */
export function registrationErrorCode(
	err: RegistrationDisabledError
): 'first_account_restricted' | 'registration_disabled' {
	return err instanceof FirstAccountRestrictedError
		? 'first_account_restricted'
		: 'registration_disabled';
}

/** How the first account can be created; `null` once any account exists. */
export type FirstAccountMode = 'operator_only' | { mode: 'named_address'; email: string } | null;

export interface AccountCreationContext {
	/** True only for a sign-in link issued with `scripts/login-link.mjs`. */
	operatorIssued?: boolean;
}

/** The address from `INITIAL_ADMIN_EMAIL`, normalised; `null` when unset. */
export function getInitialAdminEmail(): string | null {
	const email = normalizeEmail(config.initialAdminEmail);
	return email.length > 0 ? email : null;
}

/**
 * Asks the database every time: this decides who owns the instance, so a
 * cached "empty" must not outlive the first account.
 */
export async function getFirstAccountMode(db: DbOrTx): Promise<FirstAccountMode> {
	if (await userRepository.hasAny(db)) return null;
	const email = getInitialAdminEmail();
	return email ? { mode: 'named_address', email } : 'operator_only';
}

/** The rule itself, free of I/O. */
export function isFirstAccountAllowed(
	mode: Exclude<FirstAccountMode, null>,
	email: string,
	context: AccountCreationContext
): boolean {
	if (mode === 'operator_only') return context.operatorIssued === true;
	return normalizeEmail(email) === mode.email;
}

/**
 * Guard for every code path that inserts a user. A no-op once an account
 * exists.
 *
 * @throws {FirstAccountRestrictedError} the account would be the first one and
 *         the rule does not allow it.
 */
export async function assertFirstAccountAllowed(
	db: DbOrTx,
	email: string,
	context: AccountCreationContext = {}
): Promise<void> {
	const mode = await getFirstAccountMode(db);
	if (mode === null || isFirstAccountAllowed(mode, email, context)) return;
	throw new FirstAccountRestrictedError(mode === 'operator_only' ? mode : mode.mode);
}

/**
 * The guarded insert for accounts created on behalf of a team (accepted
 * invitation, SCIM provisioning). Those paths bypass closed registration by
 * design, but not the first-account rule. Returns the new user's id.
 *
 * @throws {FirstAccountRestrictedError} see {@link assertFirstAccountAllowed}.
 */
export async function createTeamAccount(
	db: DbOrTx,
	values: typeof users.$inferInsert & { teamId: string }
): Promise<string> {
	await assertFirstAccountAllowed(db, values.email);
	const [row] = await userRepository.insert(db, values).returning({ id: users.id });
	if (!row) throw new Error('createTeamAccount: insert returned no row');
	return row.id;
}
