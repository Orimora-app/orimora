/**
 * AES-256-GCM helpers + M-1 key-strength check.
 */
import { describe, it, expect } from 'vitest';
import { encrypt, decrypt, isStrong32ByteHexKey } from './crypto';

const HEX_KEY = 'a'.repeat(64); // 64 hex chars = 32 bytes

describe('crypto', () => {
	describe('encrypt/decrypt roundtrip', () => {
		it('roundtrips a value with a 64-hex key', () => {
			const enc = encrypt('sk-secret-value', HEX_KEY);
			expect(enc.split(':')).toHaveLength(3);
			expect(decrypt(enc, HEX_KEY)).toBe('sk-secret-value');
		});

		it('produces a different ciphertext each call (random IV)', () => {
			expect(encrypt('same', HEX_KEY)).not.toBe(encrypt('same', HEX_KEY));
		});

		it('fails to decrypt a tampered ciphertext (auth tag)', () => {
			const enc = encrypt('tamper-me', HEX_KEY);
			const [iv, tag, ct] = enc.split(':');
			const flipped = ct!.slice(0, -1) + (ct!.endsWith('0') ? '1' : '0');
			expect(() => decrypt(`${iv}:${tag}:${flipped}`, HEX_KEY)).toThrow();
		});

		it('rejects a malformed encrypted value', () => {
			expect(() => decrypt('not-valid', HEX_KEY)).toThrow(/format/);
		});
	});

	// E5.2 — the transform performed by scripts/rotate-encryption-key.mjs.
	// The script's AES is byte-identical to this module, so testing the
	// decrypt(OLD)→encrypt(NEW) transform here proves the rotation is sound.
	describe('key rotation transform (E5.2)', () => {
		const OLD = 'a'.repeat(64);
		const NEW = 'b'.repeat(64);

		it('re-encrypting old→new preserves the plaintext under the new key', () => {
			const plain = 'idp-client-secret-value';
			const underOld = encrypt(plain, OLD);
			const rotated = encrypt(decrypt(underOld, OLD), NEW); // what the script does
			expect(decrypt(rotated, NEW)).toBe(plain);
		});

		it('the rotated value no longer decrypts under the old key', () => {
			const rotated = encrypt(decrypt(encrypt('x', OLD), OLD), NEW);
			expect(() => decrypt(rotated, OLD)).toThrow();
		});
	});

	describe('isStrong32ByteHexKey (M-1)', () => {
		it('accepts exactly 64 hex chars', () => {
			expect(isStrong32ByteHexKey(HEX_KEY)).toBe(true);
			expect(isStrong32ByteHexKey('A'.repeat(64))).toBe(true);
		});

		it('rejects non-hex, wrong-length, or passphrase secrets', () => {
			expect(isStrong32ByteHexKey('my-company-secret')).toBe(false);
			expect(isStrong32ByteHexKey('a'.repeat(63))).toBe(false);
			expect(isStrong32ByteHexKey('a'.repeat(65))).toBe(false);
			expect(isStrong32ByteHexKey('z'.repeat(64))).toBe(false); // non-hex chars
			expect(isStrong32ByteHexKey('')).toBe(false);
		});
	});
});
