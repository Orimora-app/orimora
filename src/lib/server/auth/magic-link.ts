import { createHmac, randomBytes } from 'crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { firstRowOrThrow, type DbOrTx } from '../db';
import { magicLinkTokens, users } from '../db/schema';
import { config } from '../config';
import { logger } from '../logger';
import { normalizeEmail } from '../utils/normalize-email';
import { userRepository } from '../repositories/userRepository';
import { pseudonymiseEmailForLogs } from './log-pii';
import {
	FirstAccountRestrictedError,
	RegistrationDisabledError,
	getFirstAccountMode,
	isFirstAccountAllowed,
} from './account-creation';

export { FirstAccountRestrictedError, RegistrationDisabledError };

const TOKEN_EXPIRY_MS = 60 * 60 * 1000; // 1 hour

function hashToken(token: string): string {
	return createHmac('sha256', config.magicLinkSecret).update(token).digest('hex');
}

/**
 * Creates a magic link token for the given email address.
 * Returns the raw token to be sent in the email (never stored directly).
 */
export async function createMagicLink(db: DbOrTx, email: string): Promise<string> {
	const token = randomBytes(32).toString('hex');
	const tokenHash = hashToken(token);
	const expiresAt = new Date(Date.now() + TOKEN_EXPIRY_MS);
	const normalizedEmail = normalizeEmail(email);

	await db.insert(magicLinkTokens).values({
		email: normalizedEmail,
		tokenHash,
		expiresAt,
	});

	logger.info('Magic link created', { emailHash: pseudonymiseEmailForLogs(normalizedEmail) });
	return token;
}

export interface MagicLinkResult {
	email: string;
	userId: string | null;
	isNewUser: boolean;
	/** True for a link an operator issued with `scripts/login-link.mjs`. */
	issuedByOperator: boolean;
}

/**
 * Verifies a magic link token. Atomically marks it as used in the same
 * statement that selects it, so concurrent verify-requests cannot both
 * succeed (closes F-01-009 P1 — Race-Condition).
 *
 * Pre-fix: the legacy implementation did SELECT-then-UPDATE in two
 * separate round-trips. Two concurrent requests with the same token
 * would both see `usedAt IS NULL`, both proceed past the check, and both
 * end up authenticated — the token was effectively reusable for as long
 * as the SELECT-UPDATE window stayed open. With sub-millisecond LAN
 * latency this window is real and exploitable (especially with
 * pre-fetched email links from corporate "link previewer" bots that
 * trigger the verify URL automatically before the user even clicks).
 *
 * Fix: a single `UPDATE … WHERE usedAt IS NULL … RETURNING` makes the
 * mark-as-used and the visibility-check atomic at the SQL level.
 * Postgres holds a row-level lock during the update; only the FIRST
 * concurrent request gets a row back, every other request gets an
 * empty result and returns null. No transaction wrapping needed.
 */
export async function verifyMagicLink(db: DbOrTx, token: string): Promise<MagicLinkResult | null> {
	const tokenHash = hashToken(token);
	const now = new Date();

	const claimed = await db
		.update(magicLinkTokens)
		.set({ usedAt: now })
		.where(
			and(
				eq(magicLinkTokens.tokenHash, tokenHash),
				isNull(magicLinkTokens.usedAt),
				gt(magicLinkTokens.expiresAt, now)
			)
		)
		.returning({ email: magicLinkTokens.email, issuedBy: magicLinkTokens.issuedBy });

	const row = claimed[0];
	if (!row) return null;

	const existingUser = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, row.email))
		.limit(1);

	return {
		email: row.email,
		userId: existingUser[0]?.id ?? null,
		isNewUser: existingUser.length === 0,
		issuedByOperator: row.issuedBy === 'operator',
	};
}

export interface FindOrCreateUserOptions {
	/** Display name from OAuth profile; used only when creating a new user. */
	displayName?: string;
	/**
	 * True only when the caller redeemed a link issued with
	 * `scripts/login-link.mjs`. Without `INITIAL_ADMIN_EMAIL` that is the one
	 * way to create the first account.
	 */
	operatorIssued?: boolean;
}

export interface FindOrCreateUserResult {
	id: string;
	locale: string;
}

/**
 * Finds or creates a user for the given email.
 * Returns their user ID and stored locale preference.
 * Email is normalized to lowercase.
 *
 * @throws {FirstAccountRestrictedError} if no account exists yet and the
 *         first-account rule (`account-creation.ts`) does not allow this one
 * @throws {RegistrationDisabledError} if accounts exist, ALLOW_REGISTRATION=false
 *         and the user doesn't exist
 */
export async function findOrCreateUser(
	db: DbOrTx,
	email: string,
	options?: FindOrCreateUserOptions
): Promise<FindOrCreateUserResult> {
	const normalized = normalizeEmail(email);

	const existing = await userRepository.findByEmail(db, normalized);
	if (existing[0]) return { id: existing[0].id, locale: existing[0].locale };

	const firstAccount = await getFirstAccountMode(db);
	if (firstAccount !== null) {
		const operatorIssued = options?.operatorIssued === true;
		if (!isFirstAccountAllowed(firstAccount, normalized, { operatorIssued })) {
			logger.warn('First-account attempt blocked', {
				emailHash: pseudonymiseEmailForLogs(normalized),
				operatorIssued,
			});
			throw new FirstAccountRestrictedError(
				firstAccount === 'operator_only' ? firstAccount : firstAccount.mode
			);
		}
	} else if (!config.allowRegistration) {
		logger.warn('Registration attempt blocked', {
			emailHash: pseudonymiseEmailForLogs(normalized),
		});
		throw new RegistrationDisabledError();
	}

	const created = firstRowOrThrow(
		await userRepository.create(db, { email: normalized, name: options?.displayName }),
		'magic-link:createUser'
	);

	logger.info('New user created', { emailHash: pseudonymiseEmailForLogs(normalized) });
	return { id: created.id, locale: created.locale };
}

/**
 * `next` (optional, already validated by the caller via
 * `isSafeOAuthRedirectPath`) survives the email round-trip so the post-login
 * redirect can resume a deep link — e.g. the OAuth consent screen after a
 * session expired mid-flow. Verify re-validates it before redirecting.
 */
export function buildMagicLinkUrl(token: string, next: string | null = null): string {
	const base = `${config.appUrl}/verify?token=${token}`;
	return next ? `${base}&next=${encodeURIComponent(next)}` : base;
}
