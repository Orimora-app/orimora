#!/usr/bin/env node
/**
 * Operator reset of a second factor.
 *
 *   docker exec -it <container> node scripts/reset-mfa.mjs admin@example.com
 *
 * The last resort for an account that lost its authenticator app AND its
 * backup codes and has nobody who could reset it in the app: the only admin,
 * or the team owner, whom other admins cannot reset. Running a command inside
 * the container is the proof of being the operator.
 *
 * It deletes the account's TOTP secret and backup codes. Passkeys stay: they
 * are a factor of their own. It does not sign anyone in and prints no secret;
 * afterwards the account signs in with its sign-in link (by mail, or from
 * scripts/login-link.mjs) and sets up a new factor. When the team enforces
 * two-factor sign-in, the app sends the account to the setup page.
 *
 * The trace is written by the app, not here: the script sets
 * `users.mfa_operator_reset_at`, and on the account's next request the app
 * writes the audit entry `mfa.operator_reset` and shows the account a notice
 * (src/lib/server/services/mfa-recovery.ts).
 *
 * Standalone on purpose (plain Node + the `postgres` driver, like
 * run-migrations.mjs and login-link.mjs): it must work when the app itself is
 * unhealthy, and it adds no network endpoint. `src/tests/reset-mfa.test.ts`
 * resets a factor the app enrolled and reads the result back through the app,
 * so the two cannot drift apart.
 *
 * Design and threat model: audit/2026-11-22-mfa-recovery-erstkonto-design.md
 */
import { pathToFileURL } from 'node:url';

export class ResetMfaError extends Error {
	/**
	 * @param {'INVALID_EMAIL'|'UNKNOWN_EMAIL'|'SUSPENDED'} code
	 * @param {string} message
	 */
	constructor(code, message) {
		super(message);
		this.name = 'ResetMfaError';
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
 * Removes the TOTP secret and the backup codes of the account with `email`.
 *
 * Refused for an unknown address and for a suspended account (which includes
 * deleted, anonymised ones). An account without TOTP is left untouched and
 * unmarked.
 *
 * @param {import('postgres').Sql} sql
 * @param {{ email: string }} input
 * @returns {Promise<{ email: string, hadTotp: boolean, backupCodesRemoved: number, passkeys: number, changed: boolean }>}
 */
export async function resetMfa(sql, input) {
	const email = normalizeEmail(input.email);
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
		throw new ResetMfaError('INVALID_EMAIL', `"${input.email}" is not an email address.`);
	}

	const [user] = await sql`select id, suspended_at from users where email = ${email} limit 1`;
	if (!user) {
		throw new ResetMfaError('UNKNOWN_EMAIL', `No account uses ${email}.`);
	}
	if (user.suspended_at) {
		throw new ResetMfaError('SUSPENDED', `The account ${email} is suspended.`);
	}

	const [passkeyCount] =
		await sql`select count(*)::int as n from webauthn_credentials where user_id = ${user.id}`;
	const passkeys = Number(passkeyCount?.n ?? 0);

	// One transaction: the factor is never gone without the mark that makes
	// the app record it.
	const removed = await sql.begin(async (tx) => {
		const codes =
			await tx`delete from mfa_backup_codes where user_id = ${user.id} returning id`;
		const totp = await tx`delete from mfa_totp where user_id = ${user.id} returning user_id`;
		if (codes.length > 0 || totp.length > 0) {
			await tx`update users set mfa_operator_reset_at = now() where id = ${user.id}`;
		}
		return { codes: codes.length, totp: totp.length };
	});

	return {
		email,
		hadTotp: removed.totp > 0,
		backupCodesRemoved: removed.codes,
		passkeys,
		changed: removed.totp > 0 || removed.codes > 0,
	};
}

async function main() {
	const email = process.argv[2];
	if (!email || email.startsWith('-')) {
		console.error('Usage: node scripts/reset-mfa.mjs <email>');
		process.exit(2);
	}
	if (!process.env.DATABASE_URL) {
		console.error('DATABASE_URL is not set. Run this inside the app container.');
		process.exit(2);
	}
	const { default: postgres } = await import('postgres');
	const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
	try {
		const result = await resetMfa(sql, { email });
		if (!result.changed) {
			console.log(
				`${result.email} has no authenticator app and no backup codes. Nothing was changed.`
			);
		} else {
			console.log(
				`Second factor of ${result.email} reset: authenticator app removed, ` +
					`${result.backupCodesRemoved} backup code(s) deleted.`
			);
			console.log(
				'The account can now sign in with its sign-in link alone and should set up a new ' +
					'second factor. The reset appears in the audit log and as a notice to the ' +
					'account once it signs in.'
			);
		}
		if (result.passkeys > 0) {
			console.log(`Passkeys were kept (${result.passkeys}).`);
		}
	} catch (err) {
		if (err instanceof ResetMfaError) {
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
