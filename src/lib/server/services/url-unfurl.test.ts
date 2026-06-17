import { describe, it, expect, vi, beforeEach } from 'vitest';
import { assertSafeUnfurlUrl, UnfurlError } from './url-unfurl';

// Mock DNS so we don't need network access in unit tests AND so we can
// simulate DNS-rebinding (public hostname → private IP). The unfurl
// validator now performs an async lookup; without mocking it would either
// hit the real internet or fail in CI sandboxes.
vi.mock('node:dns/promises', () => ({
	lookup: vi.fn(),
}));

import { lookup } from 'node:dns/promises';

const lookupMock = vi.mocked(lookup);

// `lookup` has overloaded signatures (single result vs. `all: true` array).
// The validator always passes `{ all: true }` and expects `LookupAddress[]`,
// but TS picks the single-result overload by default. Cast through `unknown`
// to keep the test fixtures readable without sprinkling `as never` everywhere.
function mockResolvedAddresses(addresses: { address: string; family: 4 | 6 }[]) {
	lookupMock.mockResolvedValue(addresses as unknown as { address: string; family: number });
}

beforeEach(() => {
	lookupMock.mockReset();
	// Default: every hostname resolves to a public IP (8.8.8.8).
	mockResolvedAddresses([{ address: '8.8.8.8', family: 4 }]);
});

describe('url-unfurl assertSafeUnfurlUrl (Strang 2 — delegates to ssrf core)', () => {
	it('allows https public host', async () => {
		const u = await assertSafeUnfurlUrl('https://example.com/path?q=1');
		expect(u.hostname).toBe('example.com');
	});

	it('rejects non-https with HTTPS_ONLY code', async () => {
		await expect(assertSafeUnfurlUrl('http://example.com/')).rejects.toMatchObject({
			name: 'UnfurlError',
			code: 'HTTPS_ONLY',
		});
	});

	it('rejects localhost (extra blocked host)', async () => {
		await expect(assertSafeUnfurlUrl('https://localhost/foo')).rejects.toMatchObject({
			code: 'HOST_NOT_ALLOWED',
		});
	});

	it('rejects *.localhost (suffix match)', async () => {
		await expect(assertSafeUnfurlUrl('https://api.localhost/foo')).rejects.toMatchObject({
			code: 'HOST_NOT_ALLOWED',
		});
	});

	it('rejects *.internal (RFC-2606 intra-network namespace)', async () => {
		await expect(assertSafeUnfurlUrl('https://gitlab.internal/repo')).rejects.toMatchObject({
			code: 'HOST_NOT_ALLOWED',
		});
	});

	it('rejects private IPv4 directly without DNS', async () => {
		await expect(assertSafeUnfurlUrl('https://192.168.1.1/')).rejects.toMatchObject({
			code: 'HOST_NOT_ALLOWED',
		});
		await expect(assertSafeUnfurlUrl('https://10.0.0.1/')).rejects.toMatchObject({
			code: 'HOST_NOT_ALLOWED',
		});
	});

	it('rejects credentials in URL', async () => {
		await expect(assertSafeUnfurlUrl('https://user:pass@example.com/')).rejects.toMatchObject({
			code: 'CREDENTIALS_NOT_ALLOWED',
		});
	});

	it('rejects malformed URLs', async () => {
		await expect(assertSafeUnfurlUrl('definitely not a url')).rejects.toMatchObject({
			code: 'INVALID_URL',
		});
	});

	it('rejects AWS metadata endpoint', async () => {
		await expect(
			assertSafeUnfurlUrl('https://169.254.169.254/latest/meta-data/')
		).rejects.toMatchObject({
			code: 'HOST_NOT_ALLOWED',
		});
	});

	it('blocks DNS-rebinding: public hostname resolving to private IP — Strang 2 closes this gap', async () => {
		// This is the documented gap that the synchronous validator missed:
		// attacker.com is a perfectly public-looking hostname but DNS gives
		// back a 10.x address. Pre-Strang-2 url-unfurl would have allowed it
		// because it never resolved.
		mockResolvedAddresses([{ address: '10.1.2.3', family: 4 }]);
		await expect(assertSafeUnfurlUrl('https://attacker.example.com/')).rejects.toMatchObject({
			code: 'HOST_NOT_ALLOWED',
		});
	});

	it('blocks DNS-rebinding even if just one of multiple A-records is private', async () => {
		// Real-world rebinding payload: round-robin DNS with one public and
		// one private answer. Connect-time can pick the private one.
		mockResolvedAddresses([
			{ address: '8.8.8.8', family: 4 },
			{ address: '127.0.0.1', family: 4 },
		]);
		await expect(assertSafeUnfurlUrl('https://mixed.example.com/')).rejects.toMatchObject({
			code: 'HOST_NOT_ALLOWED',
		});
	});

	it('maps SsrfError("DNS_FAILED") to UnfurlError("HOST_NOT_ALLOWED")', async () => {
		lookupMock.mockRejectedValue(new Error('ENOTFOUND'));
		await expect(assertSafeUnfurlUrl('https://nonexistent.example/')).rejects.toMatchObject({
			code: 'HOST_NOT_ALLOWED',
		});
	});

	it('throws UnfurlError instance (not SsrfError) so callers can pattern-match', async () => {
		await expect(assertSafeUnfurlUrl('http://example.com/')).rejects.toBeInstanceOf(
			UnfurlError
		);
	});
});
