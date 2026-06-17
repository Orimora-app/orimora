import { describe, it, expect, vi, beforeEach } from 'vitest';

// We mock both the SSRF-validator's resolver AND the helper's own resolver
// because `resolveAndValidate` performs a second `dns.lookup` to obtain the
// IP set used for connection-pinning.
vi.mock('node:dns/promises', () => ({
	lookup: vi.fn(),
}));

import { lookup } from 'node:dns/promises';
import { safeOutboundFetch } from './safe-outbound-fetch';
import { SsrfError } from './ssrf';

const lookupMock = vi.mocked(lookup);

function mockResolved(addresses: { address: string; family: 4 | 6 }[]) {
	lookupMock.mockResolvedValue(addresses as unknown as { address: string; family: number });
}

beforeEach(() => {
	lookupMock.mockReset();
	mockResolved([{ address: '8.8.8.8', family: 4 }]);
});

describe('safeOutboundFetch — SSRF gate', () => {
	it('rejects HTTP URLs by default (HTTPS-only)', async () => {
		await expect(safeOutboundFetch('http://example.com/')).rejects.toMatchObject({
			code: 'DISALLOWED_SCHEME',
		});
	});

	it('rejects URLs targeting RFC-1918 IPs directly', async () => {
		await expect(safeOutboundFetch('https://10.0.0.1/admin')).rejects.toMatchObject({
			code: 'PRIVATE_IP',
		});
	});

	it('rejects URLs targeting AWS metadata endpoint', async () => {
		await expect(
			safeOutboundFetch('https://169.254.169.254/latest/meta-data/')
		).rejects.toMatchObject({ code: 'DISALLOWED_HOST' });
	});

	it('rejects DNS-rebinding (public host → private IP) at SSRF gate', async () => {
		mockResolved([{ address: '10.0.0.1', family: 4 }]);
		await expect(safeOutboundFetch('https://attacker.example.com/')).rejects.toMatchObject({
			code: 'PRIVATE_IP',
		});
	});

	it('rejects URLs with embedded credentials by default', async () => {
		await expect(safeOutboundFetch('https://user:secret@example.com/')).rejects.toMatchObject({
			code: 'CREDENTIALS_NOT_ALLOWED',
		});
	});

	it('forwards extraBlockedHosts to the underlying validator', async () => {
		await expect(
			safeOutboundFetch('https://gitlab.internal/', { extraBlockedHosts: ['.internal'] })
		).rejects.toMatchObject({ code: 'DISALLOWED_HOST' });
	});

	it('rejects DNS_FAILED when the resolver throws', async () => {
		// First call (inside assertSafeOutboundUrl) succeeds with a public IP;
		// second call (inside resolveAndValidate, post-validation) fails.
		lookupMock
			.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }] as never)
			.mockRejectedValueOnce(new Error('ENOTFOUND'));

		await expect(safeOutboundFetch('https://flaky.example.com/')).rejects.toMatchObject({
			code: 'DNS_FAILED',
		});
	});
});

describe('safeOutboundFetch — IP-literal hosts skip the second lookup', () => {
	it('does not call DNS for IPv4 literal hosts (only the validator-side call)', async () => {
		// Single-shot: validator skips DNS for literal IPs (host check); helper
		// also short-circuits since the host is already an IP. So `lookup`
		// should never be called.
		lookupMock.mockReset();
		lookupMock.mockImplementation(() => {
			throw new Error('lookup must not be called for IP-literal host');
		});

		// Public IP — passes the validator (not in private ranges) and the
		// fetch will try to reach 8.8.8.8 (which we don't actually want; we
		// just want to confirm the lookup-mock is never hit before the fetch).
		// Use a guaranteed fast-fail path: AbortSignal already aborted.
		const abort = new AbortController();
		abort.abort();
		await expect(
			safeOutboundFetch('https://8.8.8.8/', {
				init: { signal: abort.signal },
				timeoutMs: 100,
			})
		).rejects.toThrow();

		// The interesting assertion: `lookup` was never called.
		expect(lookupMock).not.toHaveBeenCalled();
	});
});

describe('safeOutboundFetch — defense-in-depth re-check at pinning step', () => {
	it('throws PRIVATE_IP if the second lookup unexpectedly returns a private IP', async () => {
		// Window where the resolver was poisoned between the validator call
		// and the pinning call. assertSafeOutboundUrl saw a public IP, but
		// the second resolve returns a private one — we must still reject.
		lookupMock
			.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }] as never)
			.mockResolvedValueOnce([{ address: '192.168.1.1', family: 4 }] as never);

		await expect(safeOutboundFetch('https://racy.example.com/')).rejects.toMatchObject({
			code: 'PRIVATE_IP',
		});
	});

	it('error is an instance of SsrfError', async () => {
		await expect(safeOutboundFetch('http://example.com/')).rejects.toBeInstanceOf(SsrfError);
	});
});
