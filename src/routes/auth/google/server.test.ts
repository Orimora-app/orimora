/**
 * /auth/google — the start of the Google sign-in. SvelteKit refuses a redirect
 * to another origin unless the route names it, so this pins that the route
 * names Google's origin and no other.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/rate-limit.ts', () => ({
	checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 99 })),
}));
vi.mock('#lib/server/config.ts', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/config.ts')>();
	return {
		...actual,
		config: { ...actual.config, googleClientId: 'client-abc', googleClientSecret: 'secret' },
		isGoogleOAuthConfigured: () => true,
	};
});

import { GET } from './+server.ts';
import { GOOGLE_OAUTH_NONCE_COOKIE } from '#lib/server/auth/oauth-helpers.ts';

describe('/auth/google', () => {
	async function start(query = '') {
		const set = vi.fn();
		try {
			await GET({
				url: new URL(`http://localhost/auth/google${query}`),
				cookies: { set, get: () => undefined, delete: vi.fn() },
				getClientAddress: () => '203.0.113.60',
			} as unknown as Parameters<typeof GET>[0]);
		} catch (thrown) {
			const redirect = thrown as { status?: number; location?: string };
			if (redirect.location) return { location: new URL(redirect.location), set };
			throw thrown;
		}
		throw new Error('did not redirect');
	}

	it('should redirect to Google with a nonce bound to this browser', async () => {
		const { location, set } = await start();

		expect(location.origin).toBe('https://accounts.google.com');
		const nonce = location.searchParams.get('nonce');
		expect(nonce).toBeTruthy();
		const stored = set.mock.calls.find((call) => call[0] === GOOGLE_OAUTH_NONCE_COOKIE);
		expect(stored?.[1]).toBe(nonce);
	});
});
