import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

/**
 * True iff `secret` is a full-strength 32-byte key expressed as exactly 64 hex
 * characters — the only input that yields the intended 256-bit key space.
 *
 * M-1: anything else falls into `resolveKey`'s zero-padding fallback below,
 * which produces a low-entropy key. `config.ts` uses this at startup to warn
 * (or, with `ENCRYPTION_KEY_STRICT=true`, hard-fail) on weak production keys.
 */
export function isStrong32ByteHexKey(secret: string): boolean {
	return /^[0-9a-fA-F]{64}$/.test(secret);
}

/**
 * Derives a 32-byte key from the provided secret.
 *
 * A 64-char hex string is used directly as the 32-byte key (the intended,
 * full-strength path). Anything else is zero-padded/truncated to 32 UTF-8 bytes
 * — a deliberately backward-compatible fallback for dev defaults and any
 * existing data already encrypted under a non-hex key. This path is LOW ENTROPY
 * and must not be used in production; `config.ts` surfaces it at startup (M-1).
 *
 * NOTE: do not change the fallback derivation without a migration — it would
 * make any data previously encrypted under a non-hex key undecryptable.
 */
function resolveKey(secret: string): Buffer {
	const hex = secret.replace(/[^0-9a-f]/gi, '');
	if (hex.length === 64) return Buffer.from(hex, 'hex');
	// Pad short secrets with zeroes (dev only; prod should use a proper 32-byte hex key)
	const padded = secret.padEnd(32, '0').slice(0, 32);
	return Buffer.from(padded, 'utf-8');
}

/**
 * Encrypts plaintext with AES-256-GCM.
 * Returns `hex(iv):hex(authTag):hex(ciphertext)` – safe to store in DB.
 */
export function encrypt(plaintext: string, keySecret: string): string {
	const key = resolveKey(keySecret);
	const iv = randomBytes(IV_LEN);
	const cipher = createCipheriv(ALGORITHM, key, iv);
	const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
	const authTag = cipher.getAuthTag();
	return `${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext.toString('hex')}`;
}

/**
 * Decrypts a value produced by `encrypt()`.
 * Throws on tampered/invalid ciphertext.
 */
export function decrypt(encrypted: string, keySecret: string): string {
	const parts = encrypted.split(':');
	if (parts.length !== 3) throw new Error('Invalid encrypted value format');
	// Length check above guarantees the three indices are defined.
	const ivHex = parts[0]!;
	const tagHex = parts[1]!;
	const ctHex = parts[2]!;
	const key = resolveKey(keySecret);
	const iv = Buffer.from(ivHex, 'hex');
	const authTag = Buffer.from(tagHex, 'hex');
	const ciphertext = Buffer.from(ctHex, 'hex');
	if (iv.length !== IV_LEN) throw new Error('Invalid IV length');
	if (authTag.length !== TAG_LEN) throw new Error('Invalid auth tag length');
	const decipher = createDecipheriv(ALGORITHM, key, iv);
	decipher.setAuthTag(authTag);
	return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf-8');
}
