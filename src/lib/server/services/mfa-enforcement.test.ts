import { describe, expect, it, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import * as OTPAuth from 'otpauth';
import { getRedis } from '#lib/server/redis.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { webauthnCredentials, mfaTotp } from '#lib/server/db/schema/index.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import { startEnrollment, confirmEnrollment } from '#lib/server/services/mfa.ts';
import { isMfaGateBlocking } from './mfa-enforcement';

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

describe('isMfaGateBlocking() — team-enforced MFA predicate', () => {
	const { getDb } = useTestTransaction();
	beforeAll(warmRedis);

	async function enrollTotp(userId: string, email: string) {
		const db = getDb();
		await startEnrollment(db, userId, email);
		const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, userId));
		const secret = decrypt(row!.secretEncrypted, config.mfaEncryptionKey);
		const code = new OTPAuth.TOTP({
			issuer: 'Orimora',
			algorithm: 'SHA1',
			digits: 6,
			period: 30,
			secret: OTPAuth.Secret.fromBase32(secret),
		}).generate();
		await confirmEnrollment(db, userId, code);
	}

	it('gate OFF → never blocking, even without a factor', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('enf-off', db);
		expect(
			await isMfaGateBlocking(db, {
				enforceMfa: false,
				userId: user.id,
				authMethod: 'magic_link',
			})
		).toBe(false);
	});

	it('gate ON + magic-link + no factor → BLOCKING', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('enf-block', db);
		expect(
			await isMfaGateBlocking(db, {
				enforceMfa: true,
				userId: user.id,
				authMethod: 'magic_link',
			})
		).toBe(true);
	});

	it('gate ON + SSO login → exempt (not blocking) even without a local factor', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('enf-sso', db);
		expect(
			await isMfaGateBlocking(db, { enforceMfa: true, userId: user.id, authMethod: 'sso' })
		).toBe(false);
	});

	it('gate ON + TOTP enrolled → satisfied (not blocking)', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('enf-totp', db);
		await enrollTotp(user.id, user.email);
		expect(
			await isMfaGateBlocking(db, {
				enforceMfa: true,
				userId: user.id,
				authMethod: 'magic_link',
			})
		).toBe(false);
	});

	it('gate ON + a passkey credential → satisfied (not blocking)', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('enf-pk', db);
		await db.insert(webauthnCredentials).values({
			userId: user.id,
			credentialId: `cred-${user.id}`,
			publicKey: 'cHVibGljLWtleQ',
			counter: 0,
			transports: null,
			name: 'Test key',
		});
		expect(
			await isMfaGateBlocking(db, {
				enforceMfa: true,
				userId: user.id,
				authMethod: 'magic_link',
			})
		).toBe(false);
	});

	it('null authMethod (pre-0073 session) treated as non-SSO → blocking when no factor', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('enf-null', db);
		expect(
			await isMfaGateBlocking(db, { enforceMfa: true, userId: user.id, authMethod: null })
		).toBe(true);
	});
});
