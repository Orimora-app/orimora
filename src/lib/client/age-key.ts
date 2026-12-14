/**
 * Derive the public key of an age recovery code — in the browser.
 *
 * The backup recovery code is an age X25519 private key
 * (`AGE-SECRET-KEY-1…`). The server stores only the public key and shows its
 * fingerprint. To let an operator check that the code in their password manager
 * still belongs to the key the instance encrypts to, the public key is derived
 * here and its fingerprint compared — the code never leaves the browser (BK-L-2).
 *
 * age encodes keys as Bech32 (BIP-173): the private key with the
 * human-readable part `age-secret-key-` (written upper-case), the public key
 * with `age`. Key derivation is X25519 through WebCrypto.
 */

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const CHECKSUM_LENGTH = 6;
const KEY_BYTES = 32;
const SECRET_HRP = 'age-secret-key-';
const PUBLIC_HRP = 'age';
const FINGERPRINT_HEX_LENGTH = 16;
/** DER header of a PKCS#8 `PrivateKeyInfo` that wraps a raw X25519 key (RFC 8410). */
const PKCS8_X25519_PREFIX = Uint8Array.from([
	0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
]);

export type RecoveryCodeErrorCode = 'INVALID_CODE' | 'UNSUPPORTED_BROWSER';

export class RecoveryCodeError extends Error {
	readonly code: RecoveryCodeErrorCode;

	constructor(code: RecoveryCodeErrorCode) {
		super(code);
		this.name = 'RecoveryCodeError';
		this.code = code;
	}
}

function polymod(values: number[]): number {
	let chk = 1;
	for (const value of values) {
		const top = chk >>> 25;
		chk = ((chk & 0x1ffffff) << 5) ^ value;
		GENERATORS.forEach((generator, i) => {
			if ((top >>> i) & 1) chk ^= generator;
		});
	}
	return chk;
}

function hrpExpand(hrp: string): number[] {
	const codes = [...hrp].map((c) => c.charCodeAt(0));
	return [...codes.map((c) => c >>> 5), 0, ...codes.map((c) => c & 31)];
}

/** Regroup bits (8 → 5 with padding when encoding, 5 → 8 without when decoding). */
function convertBits(data: number[], from: number, to: number, pad: boolean): number[] | null {
	let acc = 0;
	let bits = 0;
	const out: number[] = [];
	const maxValue = (1 << to) - 1;
	for (const value of data) {
		acc = (acc << from) | value;
		bits += from;
		while (bits >= to) {
			bits -= to;
			out.push((acc >>> bits) & maxValue);
		}
	}
	if (pad) {
		if (bits > 0) out.push((acc << (to - bits)) & maxValue);
	} else if (bits >= from || ((acc << (to - bits)) & maxValue) !== 0) {
		return null;
	}
	return out;
}

/** Decodes a Bech32 string. `null` for anything malformed or with a bad checksum. */
export function bech32Decode(input: string): { hrp: string; bytes: Uint8Array } | null {
	if (input !== input.toLowerCase() && input !== input.toUpperCase()) return null;
	const text = input.toLowerCase();
	const separator = text.lastIndexOf('1');
	if (separator < 1 || separator + 1 + CHECKSUM_LENGTH > text.length) return null;

	const hrp = text.slice(0, separator);
	const words = Array.from(text.slice(separator + 1), (c) => CHARSET.indexOf(c));
	if (words.includes(-1)) return null;
	if (polymod([...hrpExpand(hrp), ...words]) !== 1) return null;

	const bytes = convertBits(words.slice(0, -CHECKSUM_LENGTH), 5, 8, false);
	return bytes ? { hrp, bytes: Uint8Array.from(bytes) } : null;
}

export function bech32Encode(hrp: string, bytes: Uint8Array): string {
	// Padding is on, so the conversion cannot fail.
	const words = convertBits([...bytes], 8, 5, true) ?? [];
	const mod =
		polymod([
			...hrpExpand(hrp),
			...words,
			...Array.from({ length: CHECKSUM_LENGTH }, () => 0),
		]) ^ 1;
	const checksum = Array.from(
		{ length: CHECKSUM_LENGTH },
		(_, i) => (mod >>> (5 * (CHECKSUM_LENGTH - 1 - i))) & 31
	);
	return `${hrp}1${[...words, ...checksum].map((w) => CHARSET[w]).join('')}`;
}

function base64UrlToBytes(value: string): Uint8Array {
	const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
	return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

async function x25519PublicKey(privateKey: Uint8Array): Promise<Uint8Array> {
	const pkcs8 = new Uint8Array(PKCS8_X25519_PREFIX.length + privateKey.length);
	pkcs8.set(PKCS8_X25519_PREFIX);
	pkcs8.set(privateKey, PKCS8_X25519_PREFIX.length);
	try {
		const key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'X25519' }, true, [
			'deriveBits',
		]);
		const jwk = await crypto.subtle.exportKey('jwk', key);
		if (!jwk.x) throw new RecoveryCodeError('UNSUPPORTED_BROWSER');
		return base64UrlToBytes(jwk.x);
	} catch {
		// Browsers without X25519 in WebCrypto reject the algorithm.
		throw new RecoveryCodeError('UNSUPPORTED_BROWSER');
	} finally {
		pkcs8.fill(0);
	}
}

/** The age public key (`age1…`) that belongs to a recovery code. */
export async function agePublicKeyFromRecoveryCode(code: string): Promise<string> {
	const decoded = bech32Decode(code.trim());
	if (!decoded || decoded.hrp !== SECRET_HRP || decoded.bytes.length !== KEY_BYTES) {
		throw new RecoveryCodeError('INVALID_CODE');
	}
	try {
		return bech32Encode(PUBLIC_HRP, await x25519PublicKey(decoded.bytes));
	} finally {
		decoded.bytes.fill(0);
	}
}

/** Same fingerprint as the server's `fingerprintPublicKey` (backup-encryption.ts). */
export async function fingerprintAgePublicKey(publicKey: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(publicKey.trim())
	);
	return [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('')
		.slice(0, FINGERPRINT_HEX_LENGTH);
}

/** True when `code` is the private key of the public key with `fingerprint`. */
export async function recoveryCodeMatches(code: string, fingerprint: string): Promise<boolean> {
	const publicKey = await agePublicKeyFromRecoveryCode(code);
	return (await fingerprintAgePublicKey(publicKey)) === fingerprint;
}
