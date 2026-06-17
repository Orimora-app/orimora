import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
	isPrivateIp,
	validateWebhookUrl,
	validateUnfurlUrl,
	assertSafeOutboundUrl,
	SsrfError,
} from './ssrf';

// Most existing tests use literal IPs so they do not trigger DNS resolution.
// The DNS-rebinding cases below explicitly mock `lookup` to inject private
// addresses for ostensibly-public hostnames.
vi.mock('node:dns/promises', () => ({
	lookup: vi.fn(),
}));

import { lookup } from 'node:dns/promises';

const lookupMock = vi.mocked(lookup);

// See url-unfurl.test.ts for the rationale on this cast — TS picks the
// single-result `lookup` overload by default, but the validator always uses
// the array variant via `{ all: true }`.
function mockResolvedAddresses(addresses: { address: string; family: 4 | 6 }[]) {
	lookupMock.mockResolvedValue(addresses as unknown as { address: string; family: number });
}

beforeEach(() => {
	lookupMock.mockReset();
	mockResolvedAddresses([{ address: '8.8.8.8', family: 4 }]);
});

describe('isPrivateIp', () => {
	describe('IPv4', () => {
		it.each([
			['0.0.0.0', true],
			['10.0.0.1', true],
			['10.255.255.254', true],
			['127.0.0.1', true],
			['127.0.0.53', true],
			['100.64.0.1', true],
			['100.127.255.1', true],
			['169.254.0.1', true],
			['169.254.169.254', true],
			['172.16.0.1', true],
			['172.31.255.255', true],
			['192.168.0.1', true],
			['192.0.0.1', true],
			['198.18.0.1', true],
			['198.19.0.1', true],
			['240.0.0.1', true],
			['255.255.255.255', true],
			// Public IPs
			['8.8.8.8', false],
			['1.1.1.1', false],
			['93.184.216.34', false],
			['172.32.0.1', false],
			['100.128.0.1', false],
			['169.253.0.1', false],
			['198.20.0.1', false],
		])('isPrivateIp(%s) === %s', (ip, expected) => {
			expect(isPrivateIp(ip)).toBe(expected);
		});

		it('rejects malformed IPv4 addresses', () => {
			expect(isPrivateIp('not-an-ip')).toBe(false);
			expect(isPrivateIp('999.999.999.999')).toBe(false);
			expect(isPrivateIp('10.0.0')).toBe(false);
		});
	});

	describe('IPv6', () => {
		it.each([
			['::1', true],
			['::', true],
			['fe80::1', true],
			['fc00::1', true],
			['fd00::1', true],
			['::ffff:127.0.0.1', true],
			['::ffff:10.0.0.1', true],
			['2001:4860:4860::8888', false],
		])('isPrivateIp(%s) === %s', (ip, expected) => {
			expect(isPrivateIp(ip)).toBe(expected);
		});
	});
});

describe('validateWebhookUrl', () => {
	it('rejects HTTP URLs in non-development environments', async () => {
		await expect(validateWebhookUrl('http://example.com/hook')).rejects.toMatchObject({
			code: 'DISALLOWED_SCHEME',
		});
	});

	it('rejects URLs targeting RFC-1918 IPs directly', async () => {
		await expect(validateWebhookUrl('https://10.0.0.1/admin')).rejects.toMatchObject({
			code: 'PRIVATE_IP',
		});
	});

	it('rejects URLs targeting loopback by direct IP', async () => {
		await expect(validateWebhookUrl('https://127.0.0.1:5432/')).rejects.toMatchObject({
			code: 'PRIVATE_IP',
		});
	});

	it('rejects URLs targeting RFC-6598 shared address space', async () => {
		await expect(validateWebhookUrl('https://100.64.5.5/')).rejects.toMatchObject({
			code: 'PRIVATE_IP',
		});
	});

	it('rejects AWS metadata endpoint via blocked-hosts list', async () => {
		await expect(
			validateWebhookUrl('https://169.254.169.254/latest/meta-data/')
		).rejects.toMatchObject({ code: 'DISALLOWED_HOST' });
	});

	it('rejects GCP metadata hostname (no DNS lookup needed)', async () => {
		await expect(
			validateWebhookUrl('https://metadata.google.internal/computeMetadata/v1/')
		).rejects.toMatchObject({ code: 'DISALLOWED_HOST' });
	});

	it('rejects malformed URLs', async () => {
		await expect(validateWebhookUrl('not-a-url')).rejects.toBeInstanceOf(SsrfError);
	});

	it('accepts a public IPv4 literal over HTTPS', async () => {
		await expect(validateWebhookUrl('https://8.8.8.8/')).resolves.toBeUndefined();
	});

	it('rejects link-local addresses', async () => {
		await expect(validateWebhookUrl('https://169.254.42.1/')).rejects.toMatchObject({
			code: 'PRIVATE_IP',
		});
	});

	it('rejects URLs with embedded credentials (Strang 2 — uniform policy)', async () => {
		await expect(
			validateWebhookUrl('https://user:secret@example.com/hook')
		).rejects.toMatchObject({ code: 'CREDENTIALS_NOT_ALLOWED' });
	});

	it('rejects DNS-rebinding (public host → private IP) — Strang 2 regression', async () => {
		mockResolvedAddresses([{ address: '10.0.0.1', family: 4 }]);
		await expect(validateWebhookUrl('https://attacker.example.com/')).rejects.toMatchObject({
			code: 'PRIVATE_IP',
		});
	});
});

describe('assertSafeOutboundUrl (Strang 2 — generic core)', () => {
	it('returns the parsed URL on success', async () => {
		const u = await assertSafeOutboundUrl('https://example.com/path');
		expect(u.hostname).toBe('example.com');
		expect(u.pathname).toBe('/path');
	});

	it('skipDnsCheck=true bypasses the DNS resolution step', async () => {
		// If DNS were called, this would resolve to a private IP and throw.
		mockResolvedAddresses([{ address: '10.0.0.1', family: 4 }]);
		await expect(
			assertSafeOutboundUrl('https://example.com/', { skipDnsCheck: true })
		).resolves.toBeInstanceOf(URL);
		expect(lookupMock).not.toHaveBeenCalled();
	});

	it('extraBlockedHosts: exact match', async () => {
		await expect(
			assertSafeOutboundUrl('https://intranet.example/', {
				extraBlockedHosts: ['intranet.example'],
			})
		).rejects.toMatchObject({ code: 'DISALLOWED_HOST' });
	});

	it('extraBlockedHosts: leading-dot suffix match (e.g. ".internal")', async () => {
		await expect(
			assertSafeOutboundUrl('https://gitlab.internal/', { extraBlockedHosts: ['.internal'] })
		).rejects.toMatchObject({ code: 'DISALLOWED_HOST' });
		await expect(
			assertSafeOutboundUrl('https://other.com/', { extraBlockedHosts: ['.internal'] })
		).resolves.toBeInstanceOf(URL);
	});

	it('denyCredentials=false allows user:pass for legitimate Basic-Auth APIs', async () => {
		await expect(
			assertSafeOutboundUrl('https://user:pass@example.com/', { denyCredentials: false })
		).resolves.toBeInstanceOf(URL);
	});

	it('requireHttps=false allows http for plaintext-tolerant subsystems', async () => {
		await expect(
			assertSafeOutboundUrl('http://example.com/', { requireHttps: false })
		).resolves.toBeInstanceOf(URL);
	});
});

describe('validateUnfurlUrl (Strang 2 — wrapper)', () => {
	it('returns parsed URL on success (unlike validateWebhookUrl which is void)', async () => {
		const u = await validateUnfurlUrl('https://example.com/');
		expect(u.hostname).toBe('example.com');
	});

	it('blocks .internal hosts that webhook validator does not', async () => {
		await expect(validateUnfurlUrl('https://gitlab.internal/')).rejects.toMatchObject({
			code: 'DISALLOWED_HOST',
		});
	});

	it('blocks localhost (suffix-style)', async () => {
		await expect(validateUnfurlUrl('https://x.localhost/')).rejects.toMatchObject({
			code: 'DISALLOWED_HOST',
		});
	});
});

describe('allowPrivateIp escape hatch (M-3 — trusted local-network targets)', () => {
	it('blocks a private literal IP by default', async () => {
		await expect(
			assertSafeOutboundUrl('http://127.0.0.1:11434/v1', { requireHttps: false })
		).rejects.toMatchObject({ code: 'PRIVATE_IP' });
	});

	it('allows a private literal IP when allowPrivateIp is set', async () => {
		const u = await assertSafeOutboundUrl('http://127.0.0.1:11434/v1', {
			requireHttps: false,
			allowPrivateIp: true,
		});
		expect(u.hostname).toBe('127.0.0.1');
	});

	it('allows a hostname resolving to a private IP when allowPrivateIp is set', async () => {
		mockResolvedAddresses([{ address: '10.0.0.5', family: 4 }]);
		const u = await assertSafeOutboundUrl('http://ollama.lan:11434/v1', {
			requireHttps: false,
			allowPrivateIp: true,
		});
		expect(u.hostname).toBe('ollama.lan');
	});

	it('STILL blocks cloud-metadata even with allowPrivateIp', async () => {
		await expect(
			assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/', {
				requireHttps: false,
				allowPrivateIp: true,
			})
		).rejects.toMatchObject({ code: 'DISALLOWED_HOST' });
	});
});
