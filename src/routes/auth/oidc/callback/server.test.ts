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
vi.mock('#lib/server/auth/oidc-discovery.ts', () => ({
	getOidcDiscovery: vi.fn(async () => ({
		authorization_endpoint: 'https://idp.test/authorize',
		token_endpoint: 'https://idp.test/token',
		userinfo_endpoint: 'https://idp.test/userinfo',
	})),
}));
vi.mock('#lib/server/utils/ssrf.ts', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/utils/ssrf.ts')>()),
	assertSafeOutboundUrl: vi.fn(async () => {}),
}));
vi.mock('#lib/server/utils/safe-outbound-fetch.ts', () => ({
	safeOutboundFetch: userinfo.fetch,
}));
vi.mock('#lib/server/config.ts', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/config.ts')>();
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
import { groupMemberships, groups, sessions, users } from '#lib/server/db/schema/index.ts';
import {
	OIDC_OAUTH_NONCE_COOKIE,
	OIDC_OAUTH_STATE_COOKIE,
	OIDC_OAUTH_TEAM_COOKIE,
	OIDC_OAUTH_VERIFIER_COOKIE,
} from '#lib/server/auth/oauth-helpers.ts';
import { createIdentityProvider } from '#lib/server/services/identity-providers.ts';
import { bootstrapTeamGroups } from '#lib/server/setup/bootstrapSystemGroups.ts';

describe('/auth/oidc/callback', () => {
	const { getDb } = useTestTransaction();

	// The transaction spans the whole file and a subject stays linked to its
	// account, so every test signs in as its own subject.
	let subject = '';
	let sequence = 0;
	beforeEach(() => {
		userinfo.fetch.mockReset();
		provider.idToken = null;
		sequence += 1;
		subject = `subject-${sequence}`;
	});

	function claims(email: string, overrides: Record<string, unknown> = {}) {
		return {
			iss: ISSUER,
			aud: CLIENT,
			nonce: NONCE,
			exp: Math.floor(Date.now() / 1000) + 300,
			sub: subject,
			email,
			...overrides,
		};
	}

	async function callback(teamProviderId?: string): Promise<string> {
		const jar = new Map<string, string>([
			[OIDC_OAUTH_STATE_COOKIE, 'state-1'],
			[OIDC_OAUTH_VERIFIER_COOKIE, 'verifier-1'],
			[OIDC_OAUTH_NONCE_COOKIE, NONCE],
		]);
		if (teamProviderId) jar.set(OIDC_OAUTH_TEAM_COOKIE, teamProviderId);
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

	it('should open the linked account when the provider later reports another address', async () => {
		const { user: alice } = await seedTestTeam(`oidc-link-a-${Date.now()}`, getDb());
		const { user: bob } = await seedTestTeam(`oidc-link-b-${Date.now()}`, getDb());
		provider.idToken = makeIdToken(claims(alice.email));
		expect(await callback()).toBe('/home');

		provider.idToken = makeIdToken(claims(bob.email));
		expect(await callback()).toBe('/home');

		expect(await sessionCount(alice.id)).toBe(1);
		expect(await sessionCount(bob.id)).toBe(0);
	});

	it('should refuse a new subject that claims the address of a linked account', async () => {
		const { user } = await seedTestTeam(`oidc-mismatch-${Date.now()}`, getDb());
		provider.idToken = makeIdToken(claims(user.email));
		expect(await callback()).toBe('/home');

		provider.idToken = makeIdToken(claims(user.email, { sub: `${subject}-reassigned` }));
		expect(await callback()).toBe('/login?error=identity_mismatch');
	});

	it('should refuse an address the provider marks as unverified', async () => {
		const { user } = await seedTestTeam(`oidc-unverified-${Date.now()}`, getDb());
		provider.idToken = makeIdToken(claims(user.email, { email_verified: false }));

		expect(await callback()).toBe('/login?error=oauth_email_unverified');
		expect(await sessionCount(user.id)).toBe(0);
	});

	it('should refuse an address that userinfo reports for another subject', async () => {
		const { user } = await seedTestTeam(`oidc-ui-${Date.now()}`, getDb());
		provider.idToken = makeIdToken(claims(user.email, { email: undefined }));
		userinfo.fetch.mockResolvedValue({
			response: new Response(JSON.stringify({ sub: 'someone-else', email: user.email })),
		});

		expect(await callback()).toBe('/login?error=oauth_failed');
		expect(await sessionCount(user.id)).toBe(0);
	});

	it('should take the address from userinfo when it speaks about the same subject', async () => {
		const { user } = await seedTestTeam(`oidc-ui-ok-${Date.now()}`, getDb());
		provider.idToken = makeIdToken(claims(user.email, { email: undefined }));
		userinfo.fetch.mockResolvedValue({
			response: new Response(JSON.stringify({ sub: subject, email: user.email })),
		});

		expect(await callback()).toBe('/home');
		expect(await sessionCount(user.id)).toBe(1);
	});

	describe('team provider', () => {
		/** A team with system groups and an enabled provider for `domain`. */
		async function teamProvider(domain: string, autoProvision: boolean) {
			const { team, user: admin } = await seedTestTeam(`oidc-team-${domain}`, getDb());
			await bootstrapTeamGroups(getDb(), team.id);
			const created = await createIdentityProvider(
				getDb(),
				{ userId: admin.id, teamId: team.id, isSystemAdmin: true, capabilities: new Set() },
				{
					type: 'oidc',
					displayName: 'Team IdP',
					config: { issuer: ISSUER, clientId: CLIENT, clientSecret: 'secret' },
					enabled: true,
					allowedDomains: [domain],
					autoProvision,
					defaultGroup: 'Members',
				}
			);
			return { team, providerId: created.id };
		}

		it('should create the account in the team with its default group when set to', async () => {
			const domain = `auto-${Date.now()}.example`;
			const { team, providerId } = await teamProvider(domain, true);
			provider.idToken = makeIdToken(claims(`newcomer@${domain}`));

			expect(await callback(providerId)).toBe('/home');

			const [created] = await getDb()
				.select()
				.from(users)
				.where(eq(users.email, `newcomer@${domain}`));
			expect(created?.teamId).toBe(team.id);
			const memberships = await getDb()
				.select({ name: groups.name })
				.from(groupMemberships)
				.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
				.where(eq(groupMemberships.userId, created!.id));
			expect(memberships.map((row) => row.name)).toEqual(['Members']);
		});

		it('should create no account when the provider is not set to', async () => {
			const domain = `manual-${Date.now()}.example`;
			const { providerId } = await teamProvider(domain, false);
			provider.idToken = makeIdToken(claims(`newcomer@${domain}`));

			expect(await callback(providerId)).toBe('/login?error=registration_disabled');
			expect(
				await getDb()
					.select()
					.from(users)
					.where(eq(users.email, `newcomer@${domain}`))
			).toEqual([]);
		});

		it('should refuse an address outside the provider’s domains', async () => {
			const domain = `inside-${Date.now()}.example`;
			const { providerId } = await teamProvider(domain, true);
			provider.idToken = makeIdToken(claims('newcomer@outside.example'));

			expect(await callback(providerId)).toBe('/login?error=oauth_domain');
		});
	});
});
