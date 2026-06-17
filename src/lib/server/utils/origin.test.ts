import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock the config module BEFORE importing origin.ts. Each test sets the
// mock return values via `mockedConfig` and resets the origin-cache.
// The mock object is mutable so individual tests can swap in different
// origin lists / dev flags without remocking.
const mockedConfig = {
	appUrl: 'https://app.orimora.example',
	extraAllowedOrigins: [] as string[],
};
let mockedIsDev = false;

vi.mock('../config', () => ({
	get config() {
		return mockedConfig;
	},
	get isDev() {
		return mockedIsDev;
	},
}));

import { getAllowedOrigins, isAllowedOrigin, __resetAllowedOriginsCacheForTests } from './origin';

describe('isAllowedOrigin', () => {
	beforeEach(() => {
		mockedConfig.appUrl = 'https://app.orimora.example';
		mockedConfig.extraAllowedOrigins = [];
		mockedIsDev = false;
		__resetAllowedOriginsCacheForTests();
	});

	describe('canonical APP_URL', () => {
		it('accepts the canonical app origin', () => {
			expect(isAllowedOrigin('https://app.orimora.example')).toBe(true);
		});

		it('accepts the canonical app origin even with trailing slash on caller', () => {
			// URL().origin strips the path/trailing slash on both sides.
			expect(isAllowedOrigin('https://app.orimora.example/')).toBe(true);
		});

		it('rejects a typo-squatting host', () => {
			expect(isAllowedOrigin('https://app.0rimora.example')).toBe(false);
		});

		it('rejects different scheme (http vs configured https)', () => {
			expect(isAllowedOrigin('http://app.orimora.example')).toBe(false);
		});

		it('rejects different port', () => {
			expect(isAllowedOrigin('https://app.orimora.example:8443')).toBe(false);
		});

		it('rejects subdomain not in allowlist', () => {
			expect(isAllowedOrigin('https://attacker.app.orimora.example')).toBe(false);
		});

		it('is case-insensitive on the host portion (URL normalisation)', () => {
			expect(isAllowedOrigin('https://APP.ORIMORA.EXAMPLE')).toBe(true);
		});
	});

	describe('missing / malformed Origin (CSWSH defense)', () => {
		it('rejects undefined Origin', () => {
			expect(isAllowedOrigin(undefined)).toBe(false);
		});

		it('rejects null Origin (sandboxed iframe / file://)', () => {
			expect(isAllowedOrigin(null)).toBe(false);
		});

		it('rejects empty-string Origin', () => {
			expect(isAllowedOrigin('')).toBe(false);
		});

		it('rejects literal "null" string (cross-origin sandboxed iframe)', () => {
			// `Origin: null` from a sandboxed iframe arrives as the string "null".
			// URL("null") throws → normaliseOrigin returns null → reject.
			expect(isAllowedOrigin('null')).toBe(false);
		});

		it('rejects garbage that does not parse as URL', () => {
			expect(isAllowedOrigin('not a url')).toBe(false);
		});

		it('rejects URL with a path (not a valid Origin header)', () => {
			// URL("https://app.orimora.example/path").origin === "https://app.orimora.example"
			// — so this actually ACCEPTS, which is fine: it normalises away the path.
			// Test documents the normalisation semantics, not a bug.
			expect(isAllowedOrigin('https://app.orimora.example/path')).toBe(true);
		});
	});

	describe('EXTRA_ALLOWED_ORIGINS', () => {
		it('accepts an additional allowed origin', () => {
			mockedConfig.extraAllowedOrigins = ['https://staging.orimora.example'];
			__resetAllowedOriginsCacheForTests();
			expect(isAllowedOrigin('https://staging.orimora.example')).toBe(true);
			expect(isAllowedOrigin('https://app.orimora.example')).toBe(true);
		});

		it('accepts multiple additional origins', () => {
			mockedConfig.extraAllowedOrigins = [
				'https://staging.orimora.example',
				'https://acme.orimora.app',
			];
			__resetAllowedOriginsCacheForTests();
			expect(isAllowedOrigin('https://staging.orimora.example')).toBe(true);
			expect(isAllowedOrigin('https://acme.orimora.app')).toBe(true);
		});

		it('silently ignores malformed entries in the CSV', () => {
			mockedConfig.extraAllowedOrigins = ['https://valid.example', 'not-a-url', ''];
			__resetAllowedOriginsCacheForTests();
			expect(isAllowedOrigin('https://valid.example')).toBe(true);
			expect(isAllowedOrigin('not-a-url')).toBe(false);
		});
	});

	describe('dev convenience', () => {
		it('does NOT include localhost dev origins in production', () => {
			mockedIsDev = false;
			mockedConfig.appUrl = 'https://app.orimora.example';
			__resetAllowedOriginsCacheForTests();
			expect(isAllowedOrigin('http://localhost:5173')).toBe(false);
			expect(isAllowedOrigin('http://127.0.0.1:5173')).toBe(false);
			expect(isAllowedOrigin('http://localhost:5175')).toBe(false);
		});

		it('accepts localhost dev origins on the default Vite port in development', () => {
			mockedIsDev = true;
			__resetAllowedOriginsCacheForTests();
			expect(isAllowedOrigin('http://localhost:5173')).toBe(true);
			expect(isAllowedOrigin('http://127.0.0.1:5173')).toBe(true);
		});

		it('accepts ANY localhost port in development (Vite picks 5174/5175/… when 5173 is busy)', () => {
			mockedIsDev = true;
			__resetAllowedOriginsCacheForTests();
			expect(isAllowedOrigin('http://localhost:5174')).toBe(true);
			expect(isAllowedOrigin('http://localhost:5175')).toBe(true);
			expect(isAllowedOrigin('http://localhost:8080')).toBe(true);
			expect(isAllowedOrigin('http://127.0.0.1:5175')).toBe(true);
		});

		it('rejects HTTPS-localhost in dev (only http allowed for the dev escape hatch)', () => {
			mockedIsDev = true;
			__resetAllowedOriginsCacheForTests();
			expect(isAllowedOrigin('https://localhost:5173')).toBe(false);
		});

		it('rejects non-localhost hosts even in dev', () => {
			mockedIsDev = true;
			__resetAllowedOriginsCacheForTests();
			expect(isAllowedOrigin('http://evil.example:5173')).toBe(false);
			expect(isAllowedOrigin('http://localhost.evil.example:5173')).toBe(false);
		});
	});

	describe('getAllowedOrigins', () => {
		it('returns a Set with normalised origins', () => {
			mockedConfig.extraAllowedOrigins = ['https://staging.example'];
			__resetAllowedOriginsCacheForTests();
			const set = getAllowedOrigins();
			expect(set.has('https://app.orimora.example')).toBe(true);
			expect(set.has('https://staging.example')).toBe(true);
			expect(set.size).toBe(2);
		});

		it('does NOT include any localhost ports in the static set (dev escape hatch handled separately)', () => {
			mockedIsDev = true;
			__resetAllowedOriginsCacheForTests();
			const set = getAllowedOrigins();
			// The dev escape hatch lives in `isAllowedOrigin`, not in the static set —
			// keeps the set bounded and the wildcard logic auditable in one place.
			expect(set.has('http://localhost:5173')).toBe(false);
			expect(set.has('http://localhost:5175')).toBe(false);
		});

		it('caches the result across calls', () => {
			__resetAllowedOriginsCacheForTests();
			const a = getAllowedOrigins();
			const b = getAllowedOrigins();
			expect(a).toBe(b);
		});

		it('reset helper invalidates the cache', () => {
			const a = getAllowedOrigins();
			__resetAllowedOriginsCacheForTests();
			const b = getAllowedOrigins();
			expect(a).not.toBe(b);
		});
	});
});
