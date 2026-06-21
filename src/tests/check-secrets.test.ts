/**
 * Gate test for the staged-secret scanner. Verifies the pure `scanText`: real
 * credential shapes are flagged, while env references, placeholders and short
 * values stay clean.
 *
 * The secret-looking fixtures are assembled by concatenation on purpose, so this
 * source file contains no literal secret for the pre-commit scanner to flag.
 */
import { describe, it, expect } from 'vitest';
import { scanText } from '../../scripts/check-secrets.mjs';

const dq = String.fromCharCode(34); // a double quote, kept out of the source literally
const body = 'a1B2c3D4e5F6g7H8i9J0k1L2'; // 24-char filler, not a placeholder word

describe('staged-secret scanner', () => {
	it('flags real credential shapes', () => {
		expect(scanText('AKIA' + 'ABCD1234EFGH5678').length).toBeGreaterThan(0); // AWS key id
		expect(scanText('-----BEGIN ' + 'RSA PRIVATE KEY-----').length).toBeGreaterThan(0);
		expect(scanText('ghp_' + 'A'.repeat(36)).length).toBeGreaterThan(0); // GitHub token
		expect(scanText('apiKey = ' + dq + body + dq).length).toBeGreaterThan(0); // hardcoded assignment
	});

	it('stays clean on env references, placeholders and short values', () => {
		expect(scanText('const u = process.env.SECRET')).toHaveLength(0);
		expect(scanText('API_KEY=your-key-here')).toHaveLength(0);
		expect(scanText('const x = config.apiKeySecret')).toHaveLength(0);
		expect(scanText('password = ' + dq + 'abc' + dq)).toHaveLength(0);
	});
});
