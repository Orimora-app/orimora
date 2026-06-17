import { createHmac, randomBytes } from 'crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { firstRowOrThrow, type DbOrTx } from '../db';
import { magicLinkTokens, users } from '../db/schema';
import { config } from '../config';
import { logger } from '../logger';
import { pseudonymiseEmailForLogs } from './log-pii';

/**
 * Thrown when a new user tries to register but registration is disabled.
 * Callers should catch this to show a user-friendly message.
 */
export class RegistrationDisabledError extends Error {
	constructor() {
		super('Registration is currently disabled');
		this.name = 'RegistrationDisabledError';
	}
}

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
	const normalizedEmail = email.toLowerCase().trim();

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
		.returning({ email: magicLinkTokens.email });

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
	};
}

export interface FindOrCreateUserOptions {
	/** Display name from OAuth profile; used only when creating a new user. */
	displayName?: string;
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
 * @throws {RegistrationDisabledError} if ALLOW_REGISTRATION=false and the user doesn't exist
 *         (exception: the very first user is always allowed so the admin can onboard)
 */
export async function findOrCreateUser(
	db: DbOrTx,
	email: string,
	options?: FindOrCreateUserOptions
): Promise<FindOrCreateUserResult> {
	const normalized = email.toLowerCase().trim();

	const existing = await db
		.select({ id: users.id, locale: users.locale })
		.from(users)
		.where(eq(users.email, normalized))
		.limit(1);

	if (existing[0]) return { id: existing[0].id, locale: existing[0].locale };

	if (!config.allowRegistration) {
		const { count } = firstRowOrThrow(
			await db.select({ count: sql<number>`count(*)::int` }).from(users),
			'magic-link:countUsers'
		);
		if (count > 0) {
			logger.warn('Registration attempt blocked', {
				emailHash: pseudonymiseEmailForLogs(normalized),
			});
			throw new RegistrationDisabledError();
		}
	}

	const trimmedName = options?.displayName?.trim();
	const name = trimmedName || normalized.split('@')[0] || normalized;
	const created = firstRowOrThrow(
		await db
			.insert(users)
			.values({ email: normalized, name })
			.returning({ id: users.id, locale: users.locale }),
		'magic-link:createUser'
	);

	logger.info('New user created', { emailHash: pseudonymiseEmailForLogs(normalized) });
	return { id: created.id, locale: created.locale };
}

export function buildMagicLinkUrl(token: string): string {
	return `${config.appUrl}/verify?token=${token}`;
}
