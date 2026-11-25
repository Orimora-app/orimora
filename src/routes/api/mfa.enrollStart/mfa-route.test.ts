import { describe, it, expect } from 'vitest';
import * as OTPAuth from 'otpauth';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { isMfaEnabled, countUnusedBackupCodes } from '#lib/server/services/mfa.ts';
import { POST as enrollStart } from './+server';
import { POST as enrollConfirm } from '../mfa.enrollConfirm/+server';
import { POST as mfaDisable } from '../mfa.disable/+server';

function event(opts: {
	db: unknown;
	user?: { id: string; teamId: string; email: string };
	body?: unknown;
}) {
	return {
		locals: {
			db: opts.db,
			user: opts.user ?? null,
			session: opts.user ? { id: 'sess-1', userId: opts.user.id } : null,
		},
		getClientAddress: () => '203.0.113.5',
		request: new Request('http://localhost/api/mfa', {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'user-agent': 'test' },
			...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
		}),
	} as never;
}

function codeFor(secret: string): string {
	return new OTPAuth.TOTP({
		issuer: 'Orimora',
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: OTPAuth.Secret.fromBase32(secret),
	}).generate();
}

describe('MFA routes (E2.5 stage b)', () => {
	const { getDb } = useTestTransaction();

	it('rejects unauthenticated enrollment', async () => {
		await expect(enrollStart(event({ db: getDb() }))).rejects.toMatchObject({ status: 401 });
	});

	it('enroll → confirm → enabled → disable, over HTTP', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('mfa-route', db);
		const u = { id: user.id, teamId: user.teamId!, email: user.email };

		const startRes = await enrollStart(event({ db, user: u }));
		expect(startRes.status).toBe(200);
		const start = (await startRes.json()).data as { uri: string; qr: string; secret: string };
		expect(start.uri).toMatch(/^otpauth:/);
		expect(start.qr).toMatch(/^data:image\/png;base64,/);

		const confRes = await enrollConfirm(
			event({ db, user: u, body: { code: codeFor(start.secret) } })
		);
		expect(confRes.status).toBe(200);
		const conf = (await confRes.json()).data as { backupCodes: string[] };
		expect(conf.backupCodes).toHaveLength(10);
		expect(await isMfaEnabled(db, user.id)).toBe(true);

		// Wrong disable code → 400, still enabled.
		const badDisable = await mfaDisable(event({ db, user: u, body: { code: '000000' } }));
		expect(badDisable.status).toBe(400);
		expect(await isMfaEnabled(db, user.id)).toBe(true);

		// Disable with a backup code → success.
		const okDisable = await mfaDisable(
			event({ db, user: u, body: { code: conf.backupCodes[0]! } })
		);
		expect(okDisable.status).toBe(200);
		expect(await isMfaEnabled(db, user.id)).toBe(false);
		expect(await countUnusedBackupCodes(db, user.id)).toBe(0);
	});
});
