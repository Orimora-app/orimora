#!/usr/bin/env node
/**
 * Operator sign-in link.
 *
 *   docker exec -it <container> node scripts/login-link.mjs admin@example.com
 *
 * Sign-in is by emailed link, so an instance whose mail does not work cannot
 * be entered: not for the first time, and not by an admin who has no passkey
 * when the mail server goes down later. This prints a single-use sign-in link
 * for one address to the terminal of whoever can run a command inside the
 * container, which is the proof of being the operator.
 *
 * It only replaces the transport "email". The token is stored like any magic
 * link (HMAC-SHA256 with MAGIC_LINK_SECRET, never in clear) and redeemed by the
 * app's own /verify, so two-factor sign-in, single use and the registration
 * rules apply unchanged. The row is marked `issued_by = 'operator'`; on
 * redemption the app writes the audit entry and tells the user.
 *
 * Standalone on purpose (plain Node + the `postgres` driver, like
 * run-migrations.mjs): it must work when the app itself is unhealthy, and it
 * adds no network endpoint. `src/tests/login-link.test.ts` redeems a link from
 * here through the real `verifyMagicLink`, so the two cannot drift apart.
 *
 * Design and threat model: audit/2026-11-20-notfall-anmeldelink-design.md
 */
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** Shorter than a mailed link (60 min): this one is used right away. */
export const LOGIN_LINK_TTL_MS = 15 * 60 * 1000;

export const ISSUED_BY_OPERATOR = 'operator';

export class LoginLinkError extends Error {
	/**
	 * @param {'INVALID_EMAIL'|'UNKNOWN_EMAIL'|'SUSPENDED'|'MISSING_CONFIG'|'FIRST_ACCOUNT_RESTRICTED'} code
	 * @param {string} message
	 */
	constructor(code, message) {
		super(message);
		this.name = 'LoginLinkError';
		this.code = code;
	}
}

/**
 * Same normalisation as the app's `normalizeEmail`.
 * @param {string} email
 */
export function normalizeEmail(email) {
	return String(email).trim().toLowerCase();
}

/**
 * Same derivation as `hashToken` in src/lib/server/auth/magic-link.ts.
 * @param {string} token
 * @param {string} secret
 */
export function hashToken(token, secret) {
	return crypto.createHmac('sha256', secret).update(token).digest('hex');
}

/**
 * Issues a sign-in link for `email`.
 *
 * Allowed for an existing, non-suspended account, or for the first account
 * while none exists at all. An unknown address on an instance that already has
 * accounts is refused: this must not become a way around a closed
 * registration.
 *
 * The first account follows the same rule as the app
 * (src/lib/server/auth/account-creation.ts): with INITIAL_ADMIN_EMAIL set,
 * only that address; without it, any address, because running this script is
 * the proof of being the operator. The app checks again at redemption.
 *
 * @param {import('postgres').Sql} sql
 * @param {{ email: string, secret: string, appUrl: string, initialAdminEmail?: string, now?: Date }} input
 * @returns {Promise<{ url: string, email: string, expiresAt: Date, firstAccount: boolean }>}
 */
export async function issueLoginLink(sql, input) {
	if (!input.secret || !input.appUrl) {
		throw new LoginLinkError(
			'MISSING_CONFIG',
			'MAGIC_LINK_SECRET and APP_URL must be set (they are in the app container).'
		);
	}
	const email = normalizeEmail(input.email);
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
		throw new LoginLinkError('INVALID_EMAIL', `"${input.email}" is not an email address.`);
	}

	const [user] = await sql`select id, suspended_at from users where email = ${email} limit 1`;
	let firstAccount = false;
	if (!user) {
		const [anyUser] = await sql`select 1 as one from users limit 1`;
		if (anyUser) {
			throw new LoginLinkError(
				'UNKNOWN_EMAIL',
				`No account uses ${email}. A link is only issued for an existing account, ` +
					'or for the first account on an empty instance.'
			);
		}
		const named = normalizeEmail(input.initialAdminEmail ?? '');
		if (named && named !== email) {
			// Deliberately without the expected address: the variable is not a
			// secret, but this output should not hand it to whoever is guessing.
			throw new LoginLinkError(
				'FIRST_ACCOUNT_RESTRICTED',
				'No account exists yet, and INITIAL_ADMIN_EMAIL names a different address. ' +
					'Use that address, or correct the variable and restart the container.'
			);
		}
		firstAccount = true;
	} else if (user.suspended_at) {
		throw new LoginLinkError('SUSPENDED', `The account ${email} is suspended.`);
	}

	const token = crypto.randomBytes(32).toString('hex');
	const expiresAt = new Date((input.now ?? new Date()).getTime() + LOGIN_LINK_TTL_MS);
	await sql`
		insert into magic_link_tokens (email, token_hash, expires_at, issued_by)
		values (${email}, ${hashToken(token, input.secret)}, ${expiresAt}, ${ISSUED_BY_OPERATOR})
	`;

	const url = `${input.appUrl.replace(/\/+$/, '')}/verify?token=${token}`;
	return { url, email, expiresAt, firstAccount };
}

async function main() {
	const email = process.argv[2];
	if (!email || email.startsWith('-')) {
		console.error('Usage: node scripts/login-link.mjs <email>');
		process.exit(2);
	}
	if (!process.env.DATABASE_URL) {
		console.error('DATABASE_URL is not set. Run this inside the app container.');
		process.exit(2);
	}
	const { default: postgres } = await import('postgres');
	const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
	try {
		const link = await issueLoginLink(sql, {
			email,
			secret: process.env.MAGIC_LINK_SECRET ?? '',
			appUrl: process.env.APP_URL ?? '',
			initialAdminEmail: process.env.INITIAL_ADMIN_EMAIL ?? '',
		});
		const minutes = LOGIN_LINK_TTL_MS / 60000;
		console.log(
			link.firstAccount
				? `No account exists yet. This link creates the first one for ${link.email}.`
				: `Sign-in link for ${link.email}.`
		);
		console.log(
			`Valid for ${minutes} minutes, usable once. Two-factor sign-in still applies.\n`
		);
		console.log(link.url);
	} catch (err) {
		if (err instanceof LoginLinkError) {
			console.error(err.message);
			process.exitCode = 1;
		} else {
			throw err;
		}
	} finally {
		await sql.end({ timeout: 5 });
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	await main();
}
