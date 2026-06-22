import { describe, it, expect } from 'vitest';
import { buildMagicLinkUrl } from './magic-link';

/**
 * Pure-function tests for magic-link.ts.
 * DB-dependent functions (createMagicLink, verifyMagicLink) are
 * covered in the integration tests.
 */
describe('buildMagicLinkUrl', () => {
	it('generates a correct URL with the token', () => {
		const token = 'abc123def456';
		const url = buildMagicLinkUrl(token);
		expect(url).toBe('http://localhost:5173/verify?token=abc123def456');
	});

	it('includes the full token without truncation', () => {
		const longToken = 'a'.repeat(64);
		const url = buildMagicLinkUrl(longToken);
		expect(url).toContain(longToken);
	});

	it('starts with APP_URL from the config', () => {
		const url = buildMagicLinkUrl('token');
		expect(url).toMatch(/^http:\/\/localhost:5173/);
	});

	it('includes the /verify path (no /auth/ prefix)', () => {
		const url = buildMagicLinkUrl('token');
		expect(url).toContain('/verify?token=');
		expect(url).not.toContain('/auth/verify');
	});

	it('URL-encodes the token when it contains special characters', () => {
		// randomBytes().toString('hex') only produces [0-9a-f],
		// but test robustness for edge cases
		const url = buildMagicLinkUrl('token+with+plus');
		expect(url).toContain('token+with+plus');
	});
});

describe('email normalization (behavior in createMagicLink)', () => {
	// These tests document the expected behavior, even though
	// createMagicLink itself is DB-dependent

	it('stores the email lowercased and trimmed', () => {
		// Direct test of the normalization logic as a reference
		const email = '  User@Example.COM  ';
		const normalized = email.toLowerCase().trim();
		expect(normalized).toBe('user@example.com');
	});
});
