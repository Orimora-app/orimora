import * as OTPAuth from 'otpauth';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { mfaTotp } from '#lib/server/db/schema/index.ts';
import { decrypt } from '#lib/server/crypto.ts';
import { config } from '#lib/server/config.ts';
import { confirmEnrollment, startEnrollment } from '#lib/server/services/mfa.ts';

/** Enrolls and confirms TOTP for a user; returns the backup codes. */
export async function enrollTotp(
	db: DbOrTx,
	user: { id: string; email: string }
): Promise<{ backupCodes: string[] }> {
	await startEnrollment(db, user.id, user.email);
	const [row] = await db.select().from(mfaTotp).where(eq(mfaTotp.userId, user.id));
	if (!row) throw new Error('enrollTotp: enrollment row missing');
	const secret = decrypt(row.secretEncrypted, config.mfaEncryptionKey);
	const code = new OTPAuth.TOTP({
		issuer: 'Orimora',
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: OTPAuth.Secret.fromBase32(secret),
	}).generate();
	return confirmEnrollment(db, user.id, code);
}
