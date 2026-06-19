import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import * as OTPAuth from 'otpauth';
import { mfaTotp, mfaBackupCodes } from '$lib/server/db/schema';
import { encrypt, decrypt } from '$lib/server/crypto';
import { config } from '$lib/server/config';
import { DomainError } from '$lib/server/errors';
import type { DbOrTx as Db } from '$lib/server/db';

/**
 * TOTP multi-factor auth service (E2.5).
 *
 * Pure crypto helpers + team-agnostic, user-scoped DB operations. The TOTP secret
 * is AES-256-GCM-encrypted at rest; backup codes are HMAC-hashed and single-use;
 * code replay within a 30 s window is defeated by a per-user `lastUsedStep`
 * high-water mark.
 */
const ISSUER = 'Orimora';
const PERIOD = 30;
const DIGITS = 6;
const ALGORITHM = 'SHA1';
const WINDOW = 1; // ±1 step (±30 s) clock-skew tolerance
const BACKUP_CODE_COUNT = 10;

/** A business-rule violation in the MFA flow (M-1 taxonomy: domain → 400/409). */
export class MfaError extends DomainError {}

// --- pure crypto helpers ---------------------------------------------------

function buildTotp(secretBase32: string, label: string): OTPAuth.TOTP {
	return new OTPAuth.TOTP({
		issuer: ISSUER,
		label,
		algorithm: ALGORITHM,
		digits: DIGITS,
		period: PERIOD,
		secret: OTPAuth.Secret.fromBase32(secretBase32),
	});
}

/** Generates a fresh base32 secret + the otpauth:// enrollment URI. */
export function generateTotpEnrollment(accountLabel: string): { secret: string; uri: string } {
	const secret = new OTPAuth.Secret({ size: 20 }); // 160-bit, RFC 4226 recommended
	const totp = buildTotp(secret.base32, accountLabel);
	return { secret: secret.base32, uri: totp.toString() };
}

/** Current absolute TOTP time-step (counter). */
function currentStep(): number {
	return Math.floor(Date.now() / 1000 / PERIOD);
}

/**
 * Validates a 6-digit code against the secret. Returns the absolute time-step it
 * matched (for replay tracking), or null if invalid. Codes whose step is not
 * strictly greater than `minStep` are rejected (replay defence).
 */
export function verifyTotpCode(
	secretBase32: string,
	code: string,
	minStep: number | null
): number | null {
	const cleaned = code.replace(/\s+/g, '');
	if (!/^\d{6}$/.test(cleaned)) return null;
	const totp = buildTotp(secretBase32, ISSUER);
	const delta = totp.validate({ token: cleaned, window: WINDOW });
	if (delta === null) return null;
	const step = currentStep() + delta;
	if (minStep !== null && step <= minStep) return null; // replay
	return step;
}

function hashBackupCode(raw: string): string {
	return createHmac('sha256', config.mfaBackupCodeSecret)
		.update(raw.toLowerCase().replace(/-/g, ''))
		.digest('hex');
}

function constantTimeEqualHex(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	try {
		return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
	} catch {
		return false;
	}
}

/** Generates N display codes (e.g. `a1b2-c3d4`) + their hashes. */
export function generateBackupCodes(): { plain: string[]; hashes: string[] } {
	const plain: string[] = [];
	const hashes: string[] = [];
	for (let i = 0; i < BACKUP_CODE_COUNT; i++) {
		const raw = randomBytes(4).toString('hex'); // 8 hex chars
		const display = `${raw.slice(0, 4)}-${raw.slice(4)}`;
		plain.push(display);
		hashes.push(hashBackupCode(display));
	}
	return { plain, hashes };
}

// --- DB operations (user-scoped) -------------------------------------------

export async function getMfa(db: Db, userId: string) {
	const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, userId)).limit(1);
	return row ?? null;
}

/** True when the user has a CONFIRMED TOTP enrollment (MFA active). */
export async function isMfaEnabled(db: Db, userId: string): Promise<boolean> {
	const row = await getMfa(db, userId);
	return !!row?.confirmedAt;
}

/**
 * Starts (or restarts) enrollment: stores an unconfirmed secret and returns the
 * otpauth URI. Throws if MFA is already confirmed (must disable first).
 */
export async function startEnrollment(
	db: Db,
	userId: string,
	accountLabel: string
): Promise<{ uri: string; secret: string }> {
	if (await isMfaEnabled(db, userId)) throw new MfaError('MFA is already enabled');
	const { secret, uri } = generateTotpEnrollment(accountLabel);
	const secretEncrypted = encrypt(secret, config.mfaEncryptionKey);
	await db
		.insert(mfaTotp)
		.values({ userId, secretEncrypted, confirmedAt: null, lastUsedStep: null })
		.onConflictDoUpdate({
			target: mfaTotp.userId,
			set: { secretEncrypted, confirmedAt: null, lastUsedStep: null },
		});
	return { uri, secret };
}

/**
 * Confirms enrollment with a code, marks MFA active, and issues backup codes.
 * Returns the plaintext backup codes (shown once).
 */
export async function confirmEnrollment(
	db: Db,
	userId: string,
	code: string
): Promise<{ backupCodes: string[] }> {
	const row = await getMfa(db, userId);
	if (!row) throw new MfaError('No enrollment in progress');
	if (row.confirmedAt) throw new MfaError('MFA is already enabled');
	const secret = decrypt(row.secretEncrypted, config.mfaEncryptionKey);
	const step = verifyTotpCode(secret, code, row.lastUsedStep);
	if (step === null) throw new MfaError('Invalid code');

	await db
		.update(mfaTotp)
		.set({ confirmedAt: new Date(), lastUsedStep: step })
		.where(eq(mfaTotp.userId, userId));
	const codes = await resetBackupCodes(db, userId);
	return { backupCodes: codes };
}

/** Replaces the user's backup codes; returns the new plaintext set. */
export async function resetBackupCodes(db: Db, userId: string): Promise<string[]> {
	const { plain, hashes } = generateBackupCodes();
	await db.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
	await db.insert(mfaBackupCodes).values(hashes.map((codeHash) => ({ userId, codeHash })));
	return plain;
}

export async function countUnusedBackupCodes(db: Db, userId: string): Promise<number> {
	const [{ count } = { count: 0 }] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(mfaBackupCodes)
		.where(and(eq(mfaBackupCodes.userId, userId), isNull(mfaBackupCodes.usedAt)));
	return count;
}

/**
 * Verifies a TOTP code OR a single-use backup code for a confirmed user. On
 * success, advances `lastUsedStep` (TOTP) or marks the backup code used. Returns
 * the method used, or null on failure.
 */
export async function verifyForLogin(
	db: Db,
	userId: string,
	code: string
): Promise<'totp' | 'backup' | null> {
	const row = await getMfa(db, userId);
	if (!row?.confirmedAt) return null;

	const secret = decrypt(row.secretEncrypted, config.mfaEncryptionKey);
	const step = verifyTotpCode(secret, code, row.lastUsedStep);
	if (step !== null) {
		await db.update(mfaTotp).set({ lastUsedStep: step }).where(eq(mfaTotp.userId, userId));
		return 'totp';
	}

	// Fall back to a backup code (constant-time match against unused codes).
	const target = hashBackupCode(code);
	const unused = await db
		.select({ id: mfaBackupCodes.id, codeHash: mfaBackupCodes.codeHash })
		.from(mfaBackupCodes)
		.where(and(eq(mfaBackupCodes.userId, userId), isNull(mfaBackupCodes.usedAt)));
	const match = unused.find((c) => constantTimeEqualHex(c.codeHash, target));
	if (match) {
		await db
			.update(mfaBackupCodes)
			.set({ usedAt: new Date() })
			.where(eq(mfaBackupCodes.id, match.id));
		return 'backup';
	}
	return null;
}

/**
 * Disables MFA after verifying a current code (proof of possession). Throws on
 * a bad code. Use {@link adminResetMfa} for admin-driven lockout recovery.
 */
export async function disableMfaWithCode(db: Db, userId: string, code: string): Promise<void> {
	const method = await verifyForLogin(db, userId, code);
	if (!method) throw new MfaError('Invalid code');
	await adminResetMfa(db, userId);
}

/** Unconditionally removes a user's MFA (admin lockout recovery / cascade). */
export async function adminResetMfa(db: Db, userId: string): Promise<void> {
	await db.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
	await db.delete(mfaTotp).where(eq(mfaTotp.userId, userId));
}

/** Number of backup codes issued per (re)generation. */
export const BACKUP_CODES_PER_RESET = BACKUP_CODE_COUNT;
