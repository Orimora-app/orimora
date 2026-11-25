/**
 * /auth/oidc/callback — what the callback accepts as an identity.
 * Runs against the real schema; the provider side is mocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

const ISSUER = 'https://login.microsoftonline.com/3f2a1c9e-8b7d-4e6f-a5c4-1d2e3f4a5b6c/v2.0';
const CLIENT = 'client-abc';
const NONCE = 'nonce-123';

const provider = vi.hoisted(() => ({ idToken: null as string | null }));
const userinfo = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock('arctic', async (importActual) => ({
	...(await importActual<typeof import('arctic')>()),
	OAuth2Client: class {
		async validateAuthorizationCode() {
			return {
				accessToken: () => 'access-token',
				idToken: () => {
					if (provider.idToken === null) throw new Error('no id_token');
					return provider.idToken;
				},
			};
		}
	},
}));
vi.mock('$lib/server/auth/oidc-discovery', () => ({
	getOidcDiscovery: vi.fn(async () => ({
		authorization_endpoint: 'https://idp.test/authorize',
		token_endpoint: 'https://idp.test/token',
		userinfo_endpoint: 'https://idp.test/userinfo',
	})),
}));
vi.mock('$lib/server/utils/ssrf', async (importActual) => ({
	...(await importActual<typeof import('$lib/server/utils/ssrf')>()),
	assertSafeOutboundUrl: vi.fn(async () => {}),
}));
vi.mock('$lib/server/utils/safe-outbound-fetch', () => ({
	safeOutboundFetch: userinfo.fetch,
}));
vi.mock('$lib/server/config', async (importActual) => {
	const actual = await importActual<typeof import('$lib/server/config')>();
	return {
		...actual,
		config: {
			...actual.config,
			oidcIssuer:
				'https://login.microsoftonline.com/3f2a1c9e-8b7d-4e6f-a5c4-1d2e3f4a5b6c/v2.0',
			oidcClientId: 'client-abc',
			oidcClientSecret: 'secret',
		},
		isOidcOAuthConfigured: () => true,
	};
});

import { GET } from './+server';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { makeIdToken } from '../../../../tests/helpers/id-token';
import { sessions } from '$lib/server/db/schema';
import {
	OIDC_OAUTH_NONCE_COOKIE,
	OIDC_OAUTH_STATE_COOKIE,
	OIDC_OAUTH_VERIFIER_COOKIE,
} from '$lib/server/auth/oauth-helpers';

describe('/auth/oidc/callback', () => {
	const { getDb } = useTestTransaction();

	beforeEach(() => {
		userinfo.fetch.mockReset();
		provider.idToken = null;
	});

	function claims(email: string, overrides: Record<string, unknown> = {}) {
		return {
			iss: ISSUER,
			aud: CLIENT,
			nonce: NONCE,
			exp: Math.floor(Date.now() / 1000) + 300,
			sub: 'subject-1',
			email,
			...overrides,
		};
	}

	async function callback(): Promise<string> {
		const jar = new Map<string, string>([
			[OIDC_OAUTH_STATE_COOKIE, 'state-1'],
			[OIDC_OAUTH_VERIFIER_COOKIE, 'verifier-1'],
			[OIDC_OAUTH_NONCE_COOKIE, NONCE],
		]);
		try {
			await GET({
				url: new URL('http://localhost/auth/oidc/callback?code=c&state=state-1'),
				locals: { db: getDb() },
				cookies: {
					get: (name: string) => jar.get(name),
					set: vi.fn(),
					delete: vi.fn(),
				},
			} as unknown as Parameters<typeof GET>[0]);
		} catch (thrown) {
			const location = (thrown as { location?: string }).location;
			if (location) return location;
			throw thrown;
		}
		throw new Error('callback did not redirect');
	}

	async function sessionCount(userId: string): Promise<number> {
		const rows = await getDb().select().from(sessions).where(eq(sessions.userId, userId));
		return rows.length;
	}

	it('should sign an existing user in with a valid ID token', async () => {
		const { user } = await seedTestTeam(`oidc-ok-${Date.now()}`, getDb());
		provider.idToken = makeIdToken(claims(user.email));

		expect(await callback()).toBe('/home');
		expect(await sessionCount(user.id)).toBe(1);
		expect(userinfo.fetch).not.toHaveBeenCalled();
	});

	it.each([
		['a token from another tenant', { iss: 'https://login.microsoftonline.com/other/v2.0' }],
		['a token for another client', { aud: 'someone-else' }],
		['a token bound to another request', { nonce: 'stale' }],
		['a token without a subject', { sub: undefined }],
	])('should refuse %s without asking userinfo for an identity', async (_label, overrides) => {
		const { user } = await seedTestTeam(`oidc-bad-${Date.now()}`, getDb());
		provider.idToken = makeIdToken(claims(user.email, overrides));
		// Before the fix a rejected token fell back to userinfo, which would
		// have vouched for the address.
		userinfo.fetch.mockResolvedValue({
			response: new Response(JSON.stringify({ sub: 'x', email: user.email })),
		});

		expect(await callback()).toBe('/login?error=oauth_failed');
		expect(userinfo.fetch).not.toHaveBeenCalled();
		expect(await sessionCount(user.id)).toBe(0);
	});

	it('should refuse a response without an ID token', async () => {
		const { user } = await seedTestTeam(`oidc-none-${Date.now()}`, getDb());
		provider.idToken = null;

		expect(await callback()).toBe('/login?error=oauth_failed');
		expect(await sessionCount(user.id)).toBe(0);
	});

	it('should refuse an address that userinfo reports for another subject', async () => {
		const { user } = await seedTestTeam(`oidc-ui-${Date.now()}`, getDb());
		provider.idToken = makeIdToken(claims(user.email, { email: undefined }));
		userinfo.fetch.mockResolvedValue({
			response: new Response(JSON.stringify({ sub: 'subject-2', email: user.email })),
		});

		expect(await callback()).toBe('/login?error=oauth_failed');
		expect(await sessionCount(user.id)).toBe(0);
	});

	it('should take the address from userinfo when it speaks about the same subject', async () => {
		const { user } = await seedTestTeam(`oidc-ui-ok-${Date.now()}`, getDb());
		provider.idToken = makeIdToken(claims(user.email, { email: undefined }));
		userinfo.fetch.mockResolvedValue({
			response: new Response(JSON.stringify({ sub: 'subject-1', email: user.email })),
		});

		expect(await callback()).toBe('/home');
		expect(await sessionCount(user.id)).toBe(1);
	});
});
