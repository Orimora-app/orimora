import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { registerClient } from './client-registration';
import {
	validateAuthorizeRequest,
	issueAuthorizationCode,
	InvalidClientError,
	type AuthorizeRequest,
} from './authorize';
import { grantAuthorizationCode } from './token';

/**
 * Threat-labeled security suite for the OAuth flow (M7.2). Complements the
 * happy-path coverage in token.test.ts / authorize.test.ts with the specific
 * attack shapes from the threat model (internal/oauth-mcp-threat-model.md).
 */
describe('oauth security', () => {
	const { getDb } = useTestTransaction();

	async function client(seed: string, scope = 'mcp:read mcp:write') {
		const db = getDb();
		const { team, user } = await seedTestTeam('oauth-sec-' + seed, db);
		const c = await registerClient(db, {
			clientName: 'Sec ' + seed,
			redirectUris: ['https://app.example/cb'],
			scope,
		});
		return { db, team, user, client: c };
	}

	const req = (over: Partial<AuthorizeRequest>): AuthorizeRequest => ({
		responseType: 'code',
		clientId: null,
		redirectUri: 'https://app.example/cb',
		codeChallenge: 'challenge',
		codeChallengeMethod: 'S256',
		scope: 'mcp:read',
		state: null,
		...over,
	});

	describe('open redirect (exact-match guard)', () => {
		it('rejects an appended query string on the redirect_uri', async () => {
			const { db, client: c } = await client('redir-qs');
			await expect(
				validateAuthorizeRequest(
					db,
					req({
						clientId: c.clientId,
						redirectUri: 'https://app.example/cb?next=https://evil',
					})
				)
			).rejects.toBeInstanceOf(InvalidClientError);
		});
		it('rejects a different host with the same path', async () => {
			const { db, client: c } = await client('redir-host');
			await expect(
				validateAuthorizeRequest(
					db,
					req({ clientId: c.clientId, redirectUri: 'https://evil.example/cb' })
				)
			).rejects.toBeInstanceOf(InvalidClientError);
		});
		it('rejects a trailing-slash variant', async () => {
			const { db, client: c } = await client('redir-slash');
			await expect(
				validateAuthorizeRequest(
					db,
					req({ clientId: c.clientId, redirectUri: 'https://app.example/cb/' })
				)
			).rejects.toBeInstanceOf(InvalidClientError);
		});
	});

	describe('PKCE enforcement at the token endpoint', () => {
		async function mintCode(seed: string) {
			const { db, team, user, client: c } = await client('pk-' + seed);
			const verifier = `verifier-${seed}-0123456789-0123456789-0123456789`;
			const challenge = createHash('sha256').update(verifier).digest('base64url');
			const code = await issueAuthorizationCode(db, {
				client: c,
				userId: user.id,
				teamId: team.id,
				redirectUri: 'https://app.example/cb',
				scope: 'mcp:read',
				codeChallenge: challenge,
			});
			return { db, client: c, verifier, code };
		}

		it('rejects a token request with no code_verifier (invalid_request)', async () => {
			const { db, client: c, code } = await mintCode('noverifier');
			await expect(
				grantAuthorizationCode(db, {
					code,
					redirectUri: 'https://app.example/cb',
					clientId: c.clientId,
					codeVerifier: null,
				})
			).rejects.toMatchObject({ code: 'invalid_request' });
		});

		it('rejects a token request whose client_id does not match the code', async () => {
			const { db, verifier, code } = await mintCode('wrongclient');
			await expect(
				grantAuthorizationCode(db, {
					code,
					redirectUri: 'https://app.example/cb',
					clientId: 'a-different-client',
					codeVerifier: verifier,
				})
			).rejects.toMatchObject({ code: 'invalid_grant' });
		});
	});

	describe('scope escalation', () => {
		it('a client granted only mcp:read cannot authorize mcp:write', async () => {
			const { db, client: c } = await client('escalate', 'mcp:read');
			await expect(
				validateAuthorizeRequest(db, req({ clientId: c.clientId, scope: 'mcp:write' }))
			).rejects.toMatchObject({ code: 'invalid_scope' });
		});
	});
});
