import { describe, it, expect, beforeAll } from 'vitest';
import * as OTPAuth from 'otpauth';
import { and, eq } from 'drizzle-orm';
import { getRedis } from '#lib/server/redis.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

/** Warm up the lazy ioredis connection (enableOfflineQueue=false races setup). */
async function warmRedis(): Promise<void> {
	const deadline = Date.now() + 3000;
	while (Date.now() < deadline) {
		try {
			await getRedis().ping();
			return;
		} catch {
			await new Promise((r) => setTimeout(r, 50));
		}
	}
}
import { auditEvents, mfaTotp } from '#lib/server/db/schema/index.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import { startEnrollment, confirmEnrollment } from '#lib/server/services/mfa.ts';
import { verifyStepUp, STEP_UP_COOKIE } from '#lib/server/auth/step-up.ts';
import { POST as stepUp } from './+server';

function codeFor(secret: string): string {
	return new OTPAuth.TOTP({
		issuer: 'Orimora',
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: OTPAuth.Secret.fromBase32(secret),
	}).generate();
}

describe('POST /api/auth.stepUp (E2.6)', () => {
	const { getDb } = useTestTransaction();
	beforeAll(warmRedis);

	function event(db: unknown, user: { id: string; teamId: string }, code: string) {
		const cookies = new Map<string, string>();
		return {
			ev: {
				locals: {
					db,
					user: { id: user.id, teamId: user.teamId, email: 'u@x.com' },
					session: { id: 'sess-1', userId: user.id },
				},
				getClientAddress: () => '203.0.113.9',
				request: new Request('http://localhost/api/auth.stepUp', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ code }),
				}),
				cookies: { set: (n: string, v: string) => cookies.set(n, v) },
			} as never,
			cookies,
		};
	}

	async function enableMfa(db: ReturnType<typeof getDb>, userId: string, email: string) {
		await startEnrollment(db, userId, email);
		const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, userId));
		const secret = decrypt(row!.secretEncrypted, config.mfaEncryptionKey);
		const { backupCodes } = await confirmEnrollment(db, userId, codeFor(secret));
		return { secret, backupCodes };
	}

	it('sets a session-bound step-up cookie on a valid code', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('stepup-ok', db);
		// Use a backup code: the just-confirmed TOTP step is the same 30s window
		// here, so a fresh TOTP would be (correctly) rejected as a replay.
		const { backupCodes } = await enableMfa(db, user.id, user.email);

		const { ev, cookies } = event(db, { id: user.id, teamId: user.teamId! }, backupCodes[0]!);
		const res = await stepUp(ev);
		expect(res.status).toBe(200);
		const cookie = cookies.get(STEP_UP_COOKIE);
		expect(cookie).toBeTruthy();
		expect(verifyStepUp(cookie, 'sess-1')).toBe('totp');
	});

	it('audits a backup code spent on a step-up', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('stepup-backup-audit', db);
		const { backupCodes } = await enableMfa(db, user.id, user.email);

		const { ev } = event(db, { id: user.id, teamId: user.teamId! }, backupCodes[0]!);
		expect((await stepUp(ev)).status).toBe(200);

		const entries = await db
			.select()
			.from(auditEvents)
			.where(
				and(eq(auditEvents.teamId, team.id), eq(auditEvents.action, 'mfa.backup_code_used'))
			);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.metadata).toMatchObject({ context: 'step_up', remaining: 9 });
	});

	it('rejects a wrong code with 400 and no cookie', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('stepup-bad', db);
		await enableMfa(db, user.id, user.email);

		const { ev, cookies } = event(db, { id: user.id, teamId: user.teamId! }, '000000');
		const res = await stepUp(ev);
		expect(res.status).toBe(400);
		expect(cookies.get(STEP_UP_COOKIE)).toBeUndefined();
	});
});
