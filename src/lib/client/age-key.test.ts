import { describe, it, expect } from 'vitest';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
	RecoveryCodeError,
	agePublicKeyFromRecoveryCode,
	bech32Decode,
	bech32Encode,
	fingerprintAgePublicKey,
	recoveryCodeMatches,
} from './age-key';

/** A fresh X25519 pair from Node's own implementation, as raw 32-byte keys. */
function nodeKeyPair(): { privateKey: Uint8Array; publicKey: Uint8Array } {
	const pair = generateKeyPairSync('x25519');
	const pkcs8 = pair.privateKey.export({ type: 'pkcs8', format: 'der' });
	const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
	return {
		privateKey: Uint8Array.from(pkcs8.subarray(pkcs8.length - 32)),
		publicKey: Uint8Array.from(spki.subarray(spki.length - 32)),
	};
}

const recoveryCodeOf = (privateKey: Uint8Array): string =>
	bech32Encode('age-secret-key-', privateKey).toUpperCase();

describe('bech32', () => {
	it('should decode the BIP-173 reference strings', () => {
		expect(bech32Decode('A12UEL5L')).toEqual({ hrp: 'a', bytes: new Uint8Array() });
		expect(bech32Decode('abcdef1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw')?.hrp).toBe('abcdef');
	});

	it('should reject a wrong checksum, mixed case and unknown characters', () => {
		expect(bech32Decode('A12UEL5M')).toBeNull();
		expect(bech32Decode('A12uEL5L')).toBeNull();
		expect(bech32Decode('a1b2uel5l')).toBeNull();
		expect(bech32Decode('')).toBeNull();
	});

	it('should round-trip 32 bytes', () => {
		const bytes = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256);

		expect(bech32Decode(bech32Encode('age', bytes))).toEqual({ hrp: 'age', bytes });
	});
});

describe('recovery code', () => {
	it('should derive the public key Node derives for the same private key', async () => {
		const { privateKey, publicKey } = nodeKeyPair();

		const derived = await agePublicKeyFromRecoveryCode(recoveryCodeOf(privateKey));

		expect(derived).toBe(bech32Encode('age', publicKey));
		expect(derived.startsWith('age1')).toBe(true);
	});

	it('should fingerprint like the server does', async () => {
		const publicKey = bech32Encode('age', nodeKeyPair().publicKey);
		const serverFingerprint = createHash('sha256').update(publicKey).digest('hex').slice(0, 16);

		expect(await fingerprintAgePublicKey(` ${publicKey}\n`)).toBe(serverFingerprint);
	});

	it('should match its own key and not another one', async () => {
		const mine = nodeKeyPair();
		const other = nodeKeyPair();
		const fingerprint = await fingerprintAgePublicKey(bech32Encode('age', mine.publicKey));

		expect(
			await recoveryCodeMatches(`  ${recoveryCodeOf(mine.privateKey)} `, fingerprint)
		).toBe(true);
		expect(await recoveryCodeMatches(recoveryCodeOf(other.privateKey), fingerprint)).toBe(
			false
		);
	});

	it('should reject anything that is not an age private key', async () => {
		const publicKey = bech32Encode('age', nodeKeyPair().publicKey);
		const short = bech32Encode('age-secret-key-', new Uint8Array(16)).toUpperCase();

		for (const input of ['', 'not a key', publicKey, short]) {
			await expect(agePublicKeyFromRecoveryCode(input)).rejects.toBeInstanceOf(
				RecoveryCodeError
			);
			await expect(agePublicKeyFromRecoveryCode(input)).rejects.toMatchObject({
				code: 'INVALID_CODE',
			});
		}
	});
});
