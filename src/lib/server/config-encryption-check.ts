import { logger } from '#lib/server/logger.ts';
import { isStrong32ByteHexKey } from '#lib/server/crypto.ts';

/**
 * M-1 — surface weak at-rest encryption keys.
 *
 * `crypto.resolveKey` silently zero-pads any non-64-hex secret, producing a
 * low-entropy AES-256 key that protects every tenant's stored LLM/AI provider
 * keys, webhook secrets and Git PATs. `requireInProd` guarantees the keys are
 * *set* in production but never validated their *format*. This check warns
 * loudly at startup when a production key is not a proper 32-byte hex string.
 *
 * It is non-breaking by default (the derivation is unchanged, so existing
 * encrypted data still decrypts). Set `ENCRYPTION_KEY_STRICT=true` to upgrade
 * the warning to a hard boot failure once all encryption keys are confirmed to
 * be 64-char hex — generate one with:
 *   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 *
 * Lives outside `config.ts` so it takes its inputs as arguments instead of
 * reading module globals — which is what makes it testable at all.
 */
export function validateEncryptionKeys(
	keys: ReadonlyArray<readonly [name: string, value: string]>,
	opts: { strict: boolean }
): void {
	for (const [name, value] of keys) {
		if (isStrong32ByteHexKey(value)) continue;
		const message =
			`${name} is not a 64-char hex key — at-rest encryption entropy is severely ` +
			`weakened. Rotate to a 32-byte hex key generated via ` +
			`\`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"\`.`;
		if (opts.strict) {
			throw new Error(`${message} (ENCRYPTION_KEY_STRICT=true — refusing to start)`);
		}
		logger.warn('weak_encryption_key', { key: name });
	}
}
