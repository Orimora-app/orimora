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

describe('staged-secret scanner — dev/test placeholder exemption', () => {
	it('ignores dev- and test- prefixed placeholders', () => {
		// config.ts carries these as fallbacks that requireInProd refuses in
		// production. Before the exemption the gate blocked every commit that
		// merely touched that file, because it scans whole staged files.
		expect(
			scanText("const DEV_SESSION_SECRET = 'dev-session-secret-min-32-chars-long';")
		).toHaveLength(0);
		expect(scanText("const X = 'test-magic-link-secret-min-32-characters-xx';")).toHaveLength(
			0
		);
	});

	it('still flags a real secret that merely mentions dev somewhere', () => {
		// The exemption anchors at the start of the literal, so "dev" further in
		// must not buy an exemption.
		expect(scanText('apiKey = ' + dq + body + 'dev' + dq).length).toBeGreaterThan(0);
		expect(scanText('password = ' + dq + 'prod' + body + dq).length).toBeGreaterThan(0);
	});

	it('keeps flagging provider tokens regardless of any prefix', () => {
		expect(
			scanText('const devKey = ' + dq + 'ghp_' + 'B'.repeat(36) + dq).length
		).toBeGreaterThan(0);
		expect(scanText('devAws = AKIA' + 'ZZZZ1111YYYY2222').length).toBeGreaterThan(0);
	});
});
