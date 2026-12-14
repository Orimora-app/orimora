/**
 * scripts/passkeys-mark-foreign.mjs — marking passkeys of a previous hostname.
 *
 * The script is standalone (plain SQL). The integration part runs it against
 * the real schema of the test database, so a renamed table or column fails here.
 */
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import {
	MarkForeignError,
	markForeignPasskeys,
	parseArgs,
	rpIdFromAppUrl,
} from '../../scripts/passkeys-mark-foreign.mjs';
import { cleanupTeam, seedTestTeam } from './helpers/db';
import { currentRpId } from '#lib/server/services/webauthn.ts';

const OLD_HOST = 'old.example.com';

/** Stand-in for the `postgres` client that must never be reached. */
const unreachableSql = (async () => {
	throw new Error('the database must not be touched');
}) as unknown as postgres.Sql;

describe('passkeys-mark-foreign — rules', () => {
	it('should refuse something that is not a bare hostname', async () => {
		for (const rpId of ['', 'https://old.example.com', 'old.example.com/path', 'a b']) {
			await expect(
				markForeignPasskeys(unreachableSql, { rpId, currentRpId: null, apply: true })
			).rejects.toMatchObject({ code: 'INVALID_RP_ID' });
		}
	});

	it('should refuse the hostname the instance runs on now', async () => {
		const call = markForeignPasskeys(unreachableSql, {
			rpId: 'KB.example.com',
			currentRpId: 'kb.example.com',
			apply: true,
		});

		await expect(call).rejects.toBeInstanceOf(MarkForeignError);
		await expect(call).rejects.toMatchObject({ code: 'CURRENT_RP_ID' });
	});

	it('should read the hostname from APP_URL and the flags from argv', () => {
		expect(rpIdFromAppUrl('https://kb.example.com/')).toBe('kb.example.com');
		expect(rpIdFromAppUrl(undefined)).toBeNull();
		expect(parseArgs(['--rp-id', OLD_HOST])).toEqual({ rpId: OLD_HOST, apply: false });
		expect(parseArgs(['--apply', '--rp-id', OLD_HOST])).toEqual({
			rpId: OLD_HOST,
			apply: true,
		});
	});
});

/** Thrown to leave the transaction without keeping anything. */
class Rollback extends Error {}

describe('passkeys-mark-foreign — against the database', () => {
	const databaseUrl =
		process.env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase';
	const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });

	const teamIds: string[] = [];

	afterAll(async () => {
		await sql.end({ timeout: 5 });
		for (const teamId of teamIds) await cleanupTeam(teamId);
	});

	/**
	 * The script stamps every passkey without a hostname, instance-wide. Run it
	 * in a transaction that is rolled back, so passkeys of other tests in the
	 * shared database are never changed.
	 */
	async function inRolledBackTx(
		run: (tx: postgres.Sql, userId: string) => Promise<void>
	): Promise<void> {
		const { team, user } = await seedTestTeam(`mark-foreign-${Date.now()}-${teamIds.length}`);
		teamIds.push(team.id);
		await sql
			.begin(async (tx) => {
				await tx`insert into webauthn_credentials (user_id, credential_id, public_key, name, rp_id)
					values (${user.id}, ${`mf-legacy-${user.id}`}, 'AAAA', 'legacy', null),
						(${user.id}, ${`mf-current-${user.id}`}, 'AAAA', 'current', ${currentRpId()})`;
				await run(tx as unknown as postgres.Sql, user.id);
				throw new Rollback();
			})
			.catch((err: unknown) => {
				if (!(err instanceof Rollback)) throw err;
			});
	}

	const rpIdByName = async (tx: postgres.Sql, userId: string): Promise<Record<string, unknown>> =>
		Object.fromEntries(
			(await tx`select name, rp_id from webauthn_credentials where user_id = ${userId}`).map(
				(r) => [r.name, r.rp_id]
			)
		);

	it('should only report in a dry run', async () => {
		await inRolledBackTx(async (tx, userId) => {
			const result = await markForeignPasskeys(tx, {
				rpId: OLD_HOST,
				currentRpId: currentRpId(),
				apply: false,
			});

			expect(result).toMatchObject({ applied: false, changed: 0 });
			expect(result.unmarked).toBeGreaterThanOrEqual(1);
			expect(await rpIdByName(tx, userId)).toEqual({ legacy: null, current: currentRpId() });
		});
	});

	it('should stamp passkeys without a hostname and leave the others alone', async () => {
		await inRolledBackTx(async (tx, userId) => {
			const result = await markForeignPasskeys(tx, {
				rpId: OLD_HOST,
				currentRpId: currentRpId(),
				apply: true,
			});

			expect(result.applied).toBe(true);
			expect(result.changed).toBe(result.unmarked);
			expect(await rpIdByName(tx, userId)).toEqual({
				legacy: OLD_HOST,
				current: currentRpId(),
			});
		});
	});
});
