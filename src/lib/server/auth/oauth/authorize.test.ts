import { describe, it, expect } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { registerClient } from './client-registration';
import {
	validateAuthorizeRequest,
	hasValidConsent,
	recordConsent,
	buildSuccessRedirect,
	buildErrorRedirect,
	resolveTrustedRedirect,
	InvalidClientError,
	type AuthorizeRequest,
} from './authorize';

describe('oauth/authorize (Integration)', () => {
	const { getDb } = useTestTransaction();

	async function client(seed: string, scope = 'mcp:read mcp:write') {
		const db = getDb();
		await seedTestTeam('oauth-authz-' + seed, db);
		return registerClient(db, {
			clientName: 'Authz ' + seed,
			redirectUris: ['https://app.example/cb'],
			scope,
		});
	}

	const baseReq = (over: Partial<AuthorizeRequest>): AuthorizeRequest => ({
		responseType: 'code',
		clientId: null,
		redirectUri: 'https://app.example/cb',
		codeChallenge: 'challenge',
		codeChallengeMethod: 'S256',
		scope: 'mcp:read',
		state: 'xyz',
		...over,
	});

	describe('validateAuthorizeRequest', () => {
		it('throws InvalidClientError for an unknown client', async () => {
			await expect(
				validateAuthorizeRequest(getDb(), baseReq({ clientId: 'nope' }))
			).rejects.toBeInstanceOf(InvalidClientError);
		});

		it('throws InvalidClientError for a redirect_uri that is not an exact match', async () => {
			const c = await client('redir');
			await expect(
				validateAuthorizeRequest(
					getDb(),
					baseReq({ clientId: c.clientId, redirectUri: 'https://app.example/cb/extra' })
				)
			).rejects.toBeInstanceOf(InvalidClientError);
		});

		it('rejects a non-code response_type (redirectable)', async () => {
			const c = await client('rt');
			await expect(
				validateAuthorizeRequest(
					getDb(),
					baseReq({ clientId: c.clientId, responseType: 'token' })
				)
			).rejects.toMatchObject({ code: 'unsupported_response_type', redirectable: true });
		});

		it('requires PKCE S256 (redirectable invalid_request)', async () => {
			const c = await client('pkce');
			await expect(
				validateAuthorizeRequest(
					getDb(),
					baseReq({ clientId: c.clientId, codeChallenge: null })
				)
			).rejects.toMatchObject({ code: 'invalid_request', redirectable: true });
			await expect(
				validateAuthorizeRequest(
					getDb(),
					baseReq({ clientId: c.clientId, codeChallengeMethod: 'plain' })
				)
			).rejects.toMatchObject({ code: 'invalid_request' });
		});

		it('rejects scope escalation beyond the client grant', async () => {
			const c = await client('scope', 'mcp:read');
			await expect(
				validateAuthorizeRequest(
					getDb(),
					baseReq({ clientId: c.clientId, scope: 'mcp:read mcp:write' })
				)
			).rejects.toMatchObject({ code: 'invalid_scope' });
		});

		it('accepts a valid request and returns the canonical scope', async () => {
			const c = await client('ok');
			const v = await validateAuthorizeRequest(
				getDb(),
				baseReq({ clientId: c.clientId, scope: 'mcp:read' })
			);
			expect(v.client.clientId).toBe(c.clientId);
			expect(v.redirectUri).toBe('https://app.example/cb');
			expect(v.scope).toBe('mcp:read');
		});

		it('defaults missing scope to the full client grant', async () => {
			const c = await client('default');
			const v = await validateAuthorizeRequest(
				getDb(),
				baseReq({ clientId: c.clientId, scope: null })
			);
			expect(v.scope).toBe('mcp:read mcp:write');
		});
	});

	describe('consent', () => {
		it('hasValidConsent is false until recorded, then true for a covered scope', async () => {
			const db = getDb();
			const { user } = await seedTestTeam('oauth-consent-' + Date.now(), db);
			const c = await registerClient(db, {
				clientName: 'Consent',
				redirectUris: ['https://app.example/cb'],
			});
			expect(await hasValidConsent(db, user.id, c.clientId, 'mcp:read')).toBe(false);

			await recordConsent(db, user.id, c.clientId, 'mcp:read mcp:write');
			expect(await hasValidConsent(db, user.id, c.clientId, 'mcp:read')).toBe(true);
			expect(await hasValidConsent(db, user.id, c.clientId, 'mcp:read mcp:write')).toBe(true);
		});

		it('hasValidConsent is false when the request scope is wider than consent', async () => {
			const db = getDb();
			const { user } = await seedTestTeam('oauth-consent2-' + Date.now(), db);
			const c = await registerClient(db, {
				clientName: 'Consent2',
				redirectUris: ['https://app.example/cb'],
			});
			await recordConsent(db, user.id, c.clientId, 'mcp:read');
			expect(await hasValidConsent(db, user.id, c.clientId, 'mcp:read mcp:write')).toBe(
				false
			);
		});
	});

	describe('redirect builders', () => {
		it('buildSuccessRedirect appends code + state to the exact redirect_uri', () => {
			const url = buildSuccessRedirect('https://app.example/cb', 'the-code', 'st4te');
			const u = new URL(url);
			expect(u.origin + u.pathname).toBe('https://app.example/cb');
			expect(u.searchParams.get('code')).toBe('the-code');
			expect(u.searchParams.get('state')).toBe('st4te');
		});
		it('buildErrorRedirect appends error + description + state', () => {
			const url = buildErrorRedirect('https://app.example/cb', 'access_denied', 'nope', 'st');
			const u = new URL(url);
			expect(u.searchParams.get('error')).toBe('access_denied');
			expect(u.searchParams.get('error_description')).toBe('nope');
			expect(u.searchParams.get('state')).toBe('st');
		});
	});

	// Open-redirect guard of the /oauth/redirecting interstitial (CSP fix
	// 2026-08-16): only EXACTLY registered redirect_uris resolve.
	describe('resolveTrustedRedirect', () => {
		it('resolves a registered (clientId, redirectUri) pair to the client name', async () => {
			const db = getDb();
			const reg = await client('trusted');
			const res = await resolveTrustedRedirect(db, reg.clientId, 'https://app.example/cb');
			expect(res).toEqual({ clientName: 'Authz trusted' });
		});

		it('fails closed for an unregistered redirect_uri (no prefix match)', async () => {
			const db = getDb();
			const reg = await client('prefix');
			expect(
				await resolveTrustedRedirect(db, reg.clientId, 'https://app.example/cb/extra')
			).toBeNull();
			expect(
				await resolveTrustedRedirect(db, reg.clientId, 'https://evil.example/cb')
			).toBeNull();
		});

		it('fails closed for an unknown client', async () => {
			const db = getDb();
			expect(
				await resolveTrustedRedirect(db, 'no-such-client', 'https://app.example/cb')
			).toBeNull();
		});
	});
});
