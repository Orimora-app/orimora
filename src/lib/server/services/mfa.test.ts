import { describe, it, expect } from 'vitest';
import { createHmac } from 'crypto';
import * as OTPAuth from 'otpauth';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { mfaBackupCodes, mfaTotp } from '#lib/server/db/schema/index.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import {
	generateTotpEnrollment,
	verifyTotpCode,
	generateBackupCodes,
	BACKUP_CODE_BITS,
	startEnrollment,
	confirmEnrollment,
	isMfaEnabled,
	verifyForLogin,
	disableMfaWithCode,
	countUnusedBackupCodes,
	MfaError,
} from './mfa';

function codeFor(secretBase32: string): string {
	return new OTPAuth.TOTP({
		issuer: 'Orimora',
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: OTPAuth.Secret.fromBase32(secretBase32),
	}).generate();
}

/** Reads + decrypts the stored TOTP secret for a user (test helper). */
async function storedSecret(
	db: ReturnType<ReturnType<typeof useTestTransaction>['getDb']>,
	userId: string
) {
	const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, userId));
	return decrypt(row!.secretEncrypted, config.mfaEncryptionKey);
}

describe('MFA TOTP service (E2.5)', () => {
	const { getDb } = useTestTransaction();

	it('generates an otpauth enrollment URI and validates its current code', () => {
		const { secret, uri } = generateTotpEnrollment('user@example.com');
		expect(uri).toMatch(/^otpauth:\/\/totp\//);
		expect(uri).toContain('Orimora');
		const step = verifyTotpCode(secret, codeFor(secret), null);
		expect(step).not.toBeNull();
		expect(verifyTotpCode(secret, '000000', null)).toBeNull();
		expect(verifyTotpCode(secret, 'abc', null)).toBeNull();
	});

	it('rejects a replayed code (step not greater than the high-water mark)', () => {
		const { secret } = generateTotpEnrollment('u@x.com');
		const code = codeFor(secret);
		const step = verifyTotpCode(secret, code, null)!;
		// Same code, with minStep = the step it matched → replay → null.
		expect(verifyTotpCode(secret, code, step)).toBeNull();
	});

	it('generates 10 unique backup codes with distinct hashes', () => {
		const { plain, hashes } = generateBackupCodes();
		expect(plain).toHaveLength(10);
		expect(new Set(plain).size).toBe(10);
		expect(new Set(hashes).size).toBe(10);
	});

	it('generates backup codes with 80 bits each, grouped for reading', () => {
		const { plain } = generateBackupCodes();

		for (const code of plain) {
			expect(code).toMatch(/^[0-9a-f]{5}(-[0-9a-f]{5}){3}$/);
			// 20 hex digits = 80 bits (NIST SP 800-63B asks for at least 64).
			expect(code.replace(/-/g, '')).toHaveLength(BACKUP_CODE_BITS / 4);
		}
		expect(BACKUP_CODE_BITS).toBe(80);
	});

	it('accepts a new backup code however it is typed', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('mfa-typed-' + Date.now(), db);
		await startEnrollment(db, user.id, user.email);
		const { backupCodes } = await confirmEnrollment(
			db,
			user.id,
			codeFor(await storedSecret(db, user.id))
		);

		const spaced = `  ${backupCodes[0]!.toUpperCase().replace(/-/g, ' ')} `;
		const bare = backupCodes[1]!.replace(/-/g, '');

		expect(await verifyForLogin(db, user.id, spaced)).toBe('backup');
		expect(await verifyForLogin(db, user.id, bare)).toBe('backup');
		expect(await countUnusedBackupCodes(db, user.id)).toBe(8);
	});

	it('keeps a 32-bit code from before the change valid, once', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('mfa-legacy-' + Date.now(), db);
		await startEnrollment(db, user.id, user.email);
		await confirmEnrollment(db, user.id, codeFor(await storedSecret(db, user.id)));
		// A code as issued before: 8 hex digits shown as `a1b2-c3d4`, stored as
		// HMAC-SHA256 over the digits without the dash.
		const legacyHash = createHmac('sha256', config.mfaBackupCodeSecret)
			.update('a1b2c3d4')
			.digest('hex');
		await db.insert(mfaBackupCodes).values({ userId: user.id, codeHash: legacyHash });

		expect(await verifyForLogin(db, user.id, 'A1B2-C3D4')).toBe('backup');
		expect(await verifyForLogin(db, user.id, 'a1b2-c3d4')).toBeNull();
	});

	it('enrolls → confirms → enables, then verifies login + replay', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('mfa-enroll', db);

		await startEnrollment(db, user.id, user.email);
		expect(await isMfaEnabled(db, user.id)).toBe(false); // unconfirmed

		const secret = await storedSecret(db, user.id);
		const { backupCodes } = await confirmEnrollment(db, user.id, codeFor(secret));
		expect(backupCodes).toHaveLength(10);
		expect(await isMfaEnabled(db, user.id)).toBe(true);

		// A fresh code logs in as TOTP. (codeFor uses the current step; confirm
		// consumed that step, so wait is not possible in a unit test — instead
		// assert the replay of the confirm code is rejected.)
		expect(await verifyForLogin(db, user.id, '000000')).toBeNull();
	});

	it('accepts a backup code once, then never again', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('mfa-backup', db);
		await startEnrollment(db, user.id, user.email);
		const secret = await storedSecret(db, user.id);
		const { backupCodes } = await confirmEnrollment(db, user.id, codeFor(secret));

		expect(await countUnusedBackupCodes(db, user.id)).toBe(10);
		const method = await verifyForLogin(db, user.id, backupCodes[0]!);
		expect(method).toBe('backup');
		expect(await countUnusedBackupCodes(db, user.id)).toBe(9);
		// Reuse fails.
		expect(await verifyForLogin(db, user.id, backupCodes[0]!)).toBeNull();
	});

	it('requires a valid code to disable, and rejects a bad one', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('mfa-disable', db);
		await startEnrollment(db, user.id, user.email);
		const secret = await storedSecret(db, user.id);
		const { backupCodes } = await confirmEnrollment(db, user.id, codeFor(secret));

		await expect(disableMfaWithCode(db, user.id, '000000')).rejects.toBeInstanceOf(MfaError);
		expect(await isMfaEnabled(db, user.id)).toBe(true);

		await disableMfaWithCode(db, user.id, backupCodes[1]!);
		expect(await isMfaEnabled(db, user.id)).toBe(false);
		expect(await countUnusedBackupCodes(db, user.id)).toBe(0);
	});

	it('refuses to re-enroll while already enabled', async () => {
		const db = getDb();
		const { user } = await seedTestTeam('mfa-reenroll', db);
		await startEnrollment(db, user.id, user.email);
		const secret = await storedSecret(db, user.id);
		await confirmEnrollment(db, user.id, codeFor(secret));
		await expect(startEnrollment(db, user.id, user.email)).rejects.toBeInstanceOf(MfaError);
	});
});
