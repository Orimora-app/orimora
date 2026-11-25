/**
 * Tests for `getOidcDiscovery` — focuses on the F-01-008 (P1) SSRF fix.
 *
 * Pre-fix: `getOidcDiscovery` did `await fetch('${issuer}/.well-known/...')`
 * with zero validation. The OIDC_ISSUER env var is operator-configured,
 * which means a misconfigured (or malicious) value pointing at internal
 * services — `http://169.254.169.254` (AWS instance metadata),
 * `http://metadata.google.internal`, RFC-1918 hosts — would happily be
 * fetched by the server. Even a returned discovery document influencing
 * later authorization-endpoint redirects is a real exfiltration channel.
 *
 * Post-fix invariants:
 *   1. `assertSafeOutboundUrl` is invoked BEFORE any network call.
 *   2. SsrfError-class rejections are wrapped into a clear error message.
 *   3. http:// in production is rejected (HTTPS required by helper).
 *   4. Cloud metadata hostnames are rejected by hostname (no DNS needed).
 *
 * We don't hit a real OIDC provider — instead we exercise the SSRF guard
 * directly via known-bad inputs and assert the throw shape.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getOidcDiscovery, __resetOidcDiscoveryCacheForTests } from './oidc-discovery';
import * as safeFetch from '#lib/server/utils/safe-outbound-fetch.ts';

describe('getOidcDiscovery — shared Entra endpoints', () => {
	it('should refuse a shared Microsoft Entra issuer before any request leaves', async () => {
		const fetchSpy = vi.spyOn(safeFetch, 'safeOutboundFetch');

		await expect(
			getOidcDiscovery('https://login.microsoftonline.com/common/v2.0')
		).rejects.toThrow(/single Microsoft Entra tenant/);

		expect(fetchSpy).not.toHaveBeenCalled();
		fetchSpy.mockRestore();
	});
});

describe('getOidcDiscovery — F-01-008 SSRF guard', () => {
	it('rejects http:// in production-ish form (helper denies non-HTTPS)', async () => {
		// We rely on the helper's HTTPS-required default. In tests the
		// `nodeEnv` resolves to 'test' — the helper allows http only when
		// nodeEnv === 'development', so 'test' is also rejected. Either
		// way: the SsrfError is wrapped into our clear message.
		await expect(getOidcDiscovery('http://attacker.example.com')).rejects.toThrow(
			/OIDC issuer URL rejected by SSRF guard/
		);
	});

	it('rejects AWS instance-metadata IP literal (169.254.169.254)', async () => {
		await expect(getOidcDiscovery('https://169.254.169.254')).rejects.toThrow(
			/OIDC issuer URL rejected by SSRF guard/
		);
	});

	it('rejects RFC-1918 IP literal (10.0.0.1)', async () => {
		await expect(getOidcDiscovery('https://10.0.0.1')).rejects.toThrow(
			/OIDC issuer URL rejected by SSRF guard/
		);
	});

	it('rejects loopback literal (127.0.0.1)', async () => {
		await expect(getOidcDiscovery('https://127.0.0.1')).rejects.toThrow(
			/OIDC issuer URL rejected by SSRF guard/
		);
	});

	it('rejects malformed URL', async () => {
		await expect(getOidcDiscovery('not-a-url')).rejects.toThrow();
	});

	it('rejects userinfo-credentials in URL (denyCredentials)', async () => {
		await expect(getOidcDiscovery('https://user:pass@example.com')).rejects.toThrow(
			/OIDC issuer URL rejected by SSRF guard/
		);
	});
});

/**
 * F-01-017: per-issuer cache so multi-issuer setups don't trigger a
 * round-trip per alternating call (and so a brief mis-config burst can't
 * stampede the discovery endpoint).
 */
describe('getOidcDiscovery — F-01-017 per-issuer cache', () => {
	beforeEach(() => {
		__resetOidcDiscoveryCacheForTests();
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function mockSafeFetch(responder: (url: string) => Promise<Response>) {
		return vi
			.spyOn(safeFetch, 'safeOutboundFetch')
			.mockImplementation(async (rawUrl: string) => {
				const response = await responder(rawUrl);
				return {
					response,
					validatedUrl: new URL(rawUrl),
					resolvedIps: ['127.0.0.1'],
				};
			});
	}

	function discoveryResponse(issuer: string): Response {
		const body = JSON.stringify({
			authorization_endpoint: `${issuer}/auth`,
			token_endpoint: `${issuer}/token`,
			userinfo_endpoint: `${issuer}/userinfo`,
		});
		return new Response(body, {
			status: 200,
			headers: { 'content-type': 'application/json' },
		});
	}

	it('caches per issuer so alternating calls do not refetch', async () => {
		const spy = mockSafeFetch(async (url) => {
			const issuer = url.replace('/.well-known/openid-configuration', '');
			return discoveryResponse(issuer);
		});

		const a = 'https://issuer-a.example.com';
		const b = 'https://issuer-b.example.com';

		await getOidcDiscovery(a);
		await getOidcDiscovery(b);
		await getOidcDiscovery(a);
		await getOidcDiscovery(b);

		expect(spy).toHaveBeenCalledTimes(2);
	});

	it('returns the correct cached document per issuer (no cross-contamination)', async () => {
		mockSafeFetch(async (url) => {
			const issuer = url.replace('/.well-known/openid-configuration', '');
			return discoveryResponse(issuer);
		});

		const a = 'https://issuer-a.example.com';
		const b = 'https://issuer-b.example.com';

		const docA = await getOidcDiscovery(a);
		const docB = await getOidcDiscovery(b);

		expect(docA.token_endpoint).toBe(`${a}/token`);
		expect(docB.token_endpoint).toBe(`${b}/token`);
	});
});
