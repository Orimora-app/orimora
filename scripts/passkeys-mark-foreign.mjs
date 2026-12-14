#!/usr/bin/env node
/**
 * Mark passkeys of a previous hostname after a domain change.
 *
 *   docker exec -it <container> node scripts/passkeys-mark-foreign.mjs --rp-id old.example.com
 *   docker exec -it <container> node scripts/passkeys-mark-foreign.mjs --rp-id old.example.com --apply
 *
 * A passkey only works on the hostname it was registered for (the `APP_URL`
 * hostname). Passkeys registered before the `rp_id` column existed carry no
 * hostname; the app treats them as usable until they prove it. After moving
 * such an instance to a new domain they never will, yet they still count as a
 * factor, so their owners can neither add nor remove a passkey.
 *
 * This stamps every passkey WITHOUT a hostname with the old one. The app then
 * shows them as "registered for <old host>" and stops counting them as a
 * factor. Passkeys that already carry a hostname are never touched. Without
 * `--apply` it only reports how many rows it would change.
 *
 * Run it once after the domain change. Passkeys registered afterwards always
 * carry their hostname and are never affected.
 *
 * Standalone on purpose (plain Node + the `postgres` driver, like
 * reset-mfa.mjs): it adds no network endpoint, and running a command inside
 * the container is the proof of being the operator.
 *
 * Design and threat model: audit/2026-12-14-passkey-domainwechsel-design.md
 */
import { pathToFileURL } from 'node:url';

export class MarkForeignError extends Error {
	/**
	 * @param {'INVALID_RP_ID'|'CURRENT_RP_ID'} code
	 * @param {string} message
	 */
	constructor(code, message) {
		super(message);
		this.name = 'MarkForeignError';
		this.code = code;
	}
}

/**
 * Same derivation as the app's `getRpId()` in services/webauthn.ts.
 * @param {string | undefined} appUrl
 * @returns {string | null}
 */
export function rpIdFromAppUrl(appUrl) {
	try {
		return new URL(String(appUrl)).hostname;
	} catch {
		return null;
	}
}

/**
 * Stamps passkeys without a hostname with `rpId`.
 *
 * Refused when `rpId` is not a bare hostname, and when it is the hostname the
 * instance runs on now: that would mark usable passkeys as usable, which is
 * what the app does by itself, so the call can only be a mistake.
 *
 * @param {import('postgres').Sql} sql
 * @param {{ rpId: string, currentRpId: string | null, apply: boolean }} input
 * @returns {Promise<{ rpId: string, unmarked: number, changed: number, applied: boolean }>}
 */
export async function markForeignPasskeys(sql, input) {
	const rpId = String(input.rpId ?? '')
		.trim()
		.toLowerCase();
	if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(rpId)) {
		throw new MarkForeignError(
			'INVALID_RP_ID',
			`"${input.rpId}" is not a hostname. Pass the old host without scheme or path, e.g. old.example.com.`
		);
	}
	if (input.currentRpId && rpId === input.currentRpId.toLowerCase()) {
		throw new MarkForeignError(
			'CURRENT_RP_ID',
			`${rpId} is the hostname this instance runs on. Pass the hostname it ran on before.`
		);
	}

	const [count] =
		await sql`select count(*)::int as n from webauthn_credentials where rp_id is null`;
	const unmarked = Number(count?.n ?? 0);
	if (!input.apply || unmarked === 0) {
		return { rpId, unmarked, changed: 0, applied: false };
	}

	const rows =
		await sql`update webauthn_credentials set rp_id = ${rpId} where rp_id is null returning id`;
	return { rpId, unmarked, changed: rows.length, applied: true };
}

/** @param {string[]} argv */
export function parseArgs(argv) {
	const at = argv.indexOf('--rp-id');
	const rpId = at >= 0 ? argv[at + 1] : undefined;
	return { rpId, apply: argv.includes('--apply') };
}

async function main() {
	const { rpId, apply } = parseArgs(process.argv.slice(2));
	if (!rpId || rpId.startsWith('-')) {
		console.error('Usage: node scripts/passkeys-mark-foreign.mjs --rp-id <old-host> [--apply]');
		process.exit(2);
	}
	if (!process.env.DATABASE_URL) {
		console.error('DATABASE_URL is not set. Run this inside the app container.');
		process.exit(2);
	}
	const { default: postgres } = await import('postgres');
	const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
	try {
		const result = await markForeignPasskeys(sql, {
			rpId,
			currentRpId: rpIdFromAppUrl(process.env.APP_URL),
			apply,
		});
		if (result.unmarked === 0) {
			console.log('No passkey without a hostname. Nothing to do.');
		} else if (!result.applied) {
			console.log(
				`${result.unmarked} passkey(s) carry no hostname and would be marked as registered ` +
					`for ${result.rpId}. Nothing was changed. Run again with --apply to do it.`
			);
		} else {
			console.log(
				`${result.changed} passkey(s) marked as registered for ${result.rpId}. Their owners ` +
					'see them as not usable here and can add a new passkey.'
			);
		}
	} catch (err) {
		if (err instanceof MarkForeignError) {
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
