import { describe, it, expect } from 'vitest';
import { isSafeOAuthRedirectPath } from './oauth-helpers';

describe('isSafeOAuthRedirectPath', () => {
	it('allows internal paths', () => {
		expect(isSafeOAuthRedirectPath('/home')).toBe(true);
		expect(isSafeOAuthRedirectPath('/doc/abc')).toBe(true);
		expect(isSafeOAuthRedirectPath('/')).toBe(true);
	});

	it('rejects protocol-relative and external-looking paths', () => {
		expect(isSafeOAuthRedirectPath('//evil.com')).toBe(false);
		expect(isSafeOAuthRedirectPath('https://evil.com')).toBe(false);
	});

	it('rejects empty and overlong strings', () => {
		expect(isSafeOAuthRedirectPath('')).toBe(false);
		expect(isSafeOAuthRedirectPath(`/${'a'.repeat(3000)}`)).toBe(false);
	});

	/**
	 * F-01-018: Chrome, Firefox and Safari all normalise `\` to `/` when
	 * parsing the `Location` header. Pre-fix `isSafeOAuthRedirectPath` only
	 * checked for the protocol-relative prefix `//` — `\\evil.com` slipped
	 * through because it starts with `/` and the second char is `\`, not `/`.
	 */
	describe('F-01-018 — backslash bypass', () => {
		it('rejects /\\evil.com (classic backslash bypass)', () => {
			expect(isSafeOAuthRedirectPath('/\\evil.com')).toBe(false);
		});

		it('rejects /\\\\evil.com (double backslash)', () => {
			expect(isSafeOAuthRedirectPath('/\\\\evil.com')).toBe(false);
		});

		it('rejects backslash anywhere in the path (defense-in-depth)', () => {
			expect(isSafeOAuthRedirectPath('/foo\\bar')).toBe(false);
			expect(isSafeOAuthRedirectPath('/foo/bar\\')).toBe(false);
		});

		it('rejects URL-encoded backslash %5C', () => {
			expect(isSafeOAuthRedirectPath('/%5Cevil.com')).toBe(false);
			expect(isSafeOAuthRedirectPath('/%5cevil.com')).toBe(false);
		});

		it('rejects backslash-prefixed strings even without a leading slash', () => {
			expect(isSafeOAuthRedirectPath('\\\\evil.com')).toBe(false);
			expect(isSafeOAuthRedirectPath('\\evil.com')).toBe(false);
		});
	});
});
