/**
 * /verify/totp — signing in with a backup code leaves a trace.
 *
 * A backup code replaces the authenticator app for one sign-in. The account's
 * team must be able to see that it happened (audit entry), and the account is
 * told when the codes run out. Runs against the real schema.
 */
import { describe, expect, it, vi } from 'vitest';
import * as OTPAuth from 'otpauth';
import { and, eq } from 'drizzle-orm';

vi.mock('#lib/server/rate-limit.ts', () => ({
	checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 99 })),
}));

import { actions } from './+page.server';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { auditEvents, mfaTotp, sessions, users } from '#lib/server/db/schema/index.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import { confirmEnrollment, startEnrollment } from '#lib/server/services/mfa.ts';
import {
	MFA_PENDING_COOKIE,
	signMfaPending,
	type PendingAuthMethod,
} from '#lib/server/auth/mfa-pending.ts';

describe('/verify/totp — backup code', () => {
	const { getDb } = useTestTransaction();

	async function enrolledUser(label: string) {
		const db = getDb();
		const { team, user } = await seedTestTeam(`${label}-${Date.now()}`, db);
		await startEnrollment(db, user.id, user.email);
		const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, user.id));
		const secret = decrypt(row!.secretEncrypted, config.mfaEncryptionKey);
		const code = new OTPAuth.TOTP({
			issuer: 'Orimora',
			algorithm: 'SHA1',
			digits: 6,
			period: 30,
			secret: OTPAuth.Secret.fromBase32(secret),
		}).generate();
		const { backupCodes } = await confirmEnrollment(db, user.id, code);
		return { team, user, backupCodes };
	}

	function submit(userId: string, code: string, authMethod?: PendingAuthMethod) {
		const body = new FormData();
		body.set('code', code);
		const pending = signMfaPending(userId, authMethod);
		return actions.default!({
			request: new Request('http://localhost/verify/totp', { method: 'POST', body }),
			url: new URL('http://localhost/verify/totp'),
			locals: { db: getDb() },
			cookies: {
				get: (name: string) => (name === MFA_PENDING_COOKIE ? pending : undefined),
				set: vi.fn(),
				delete: vi.fn(),
			},
			getClientAddress: () => '10.4.4.4',
		} as unknown as Parameters<NonNullable<typeof actions.default>>[0]);
	}

	async function backupCodeAudit(teamId: string) {
		return getDb()
			.select()
			.from(auditEvents)
			.where(
				and(eq(auditEvents.teamId, teamId), eq(auditEvents.action, 'mfa.backup_code_used'))
			);
	}

	it('accepts a full-length backup code and writes the audit entry', async () => {
		const { team, user, backupCodes } = await enrolledUser('totp-backup');

		await expect(submit(user.id, backupCodes[0]!)).rejects.toMatchObject({
			status: 303,
			location: '/home',
		});

		const signedIn = await getDb().select().from(sessions).where(eq(sessions.userId, user.id));
		expect(signedIn).toHaveLength(1);
		const entries = await backupCodeAudit(team.id);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			actorId: user.id,
			resourceId: user.id,
			severity: 'warning',
			ipAddress: '10.4.4.4',
			metadata: { context: 'login', remaining: 9 },
		});
	});

	it('should record the first factor of the sign-in on the session', async () => {
		const { user, backupCodes } = await enrolledUser('totp-method');

		try {
			await submit(user.id, backupCodes[0]!, 'oauth_social');
		} catch (thrown) {
			if ((thrown as { status?: number }).status !== 303) throw thrown;
		}

		const [session] = await getDb().select().from(sessions).where(eq(sessions.userId, user.id));
		expect(session?.authMethod).toBe('oauth_social');
	});

	it('tells the account when two or fewer codes are left', async () => {
		const { user, backupCodes } = await enrolledUser('totp-low');

		for (const code of backupCodes.slice(0, 8)) {
			await expect(submit(user.id, code)).rejects.toMatchObject({ status: 303 });
		}

		const [row] = await getDb()
			.select({ preferences: users.preferences })
			.from(users)
			.where(eq(users.id, user.id));
		expect(row?.preferences).toMatchObject({ backupCodesLowNotice: true });
	});

	it('writes no backup-code entry for a wrong code', async () => {
		const { team, user } = await enrolledUser('totp-wrong');

		const result = await submit(user.id, '00000-00000-00000-00000');

		expect(result).toMatchObject({ status: 400 });
		expect(await backupCodeAudit(team.id)).toEqual([]);
	});
});
