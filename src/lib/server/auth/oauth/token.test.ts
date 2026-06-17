import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import {
	oauthAuthorizationCodes,
	oauthAccessTokens,
	oauthRefreshTokens,
	oauthConsents,
} from '$lib/server/db/schema';
import { registerClient } from './client-registration';
import { issueAuthorizationCode } from './authorize';
import { grantAuthorizationCode, grantRefreshToken, revokeToken, TokenError } from './token';

/** Build a PKCE verifier/challenge pair (S256). */
function pkce(seed: string): { verifier: string; challenge: string } {
	const verifier = `verifier-${seed}-0123456789-0123456789-0123456789`;
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	return { verifier, challenge };
}

describe('oauth/token (Integration)', () => {
	const { getDb } = useTestTransaction();

	async function setup(seed: string, scope = 'mcp:read mcp:write') {
		const db = getDb();
		const { team, user } = await seedTestTeam('oauth-tok-' + seed, db);
		const client = await registerClient(db, {
			clientName: 'Tok ' + seed,
			redirectUris: ['https://app.example/cb'],
			scope,
		});
		const { verifier, challenge } = pkce(seed);
		const code = await issueAuthorizationCode(db, {
			client,
			userId: user.id,
			teamId: team.id,
			redirectUri: 'https://app.example/cb',
			scope,
			codeChallenge: challenge,
		});
		return { db, team, user, client, verifier, code };
	}

	it('exchanges a valid code (with PKCE) for tokens and records consent', async () => {
		const { db, user, client, verifier, code } = await setup('happy');
		const res = await grantAuthorizationCode(db, {
			code,
			redirectUri: 'https://app.example/cb',
			clientId: client.clientId,
			codeVerifier: verifier,
		});
		expect(res.accessToken.startsWith('mcp_')).toBe(true);
		expect(res.refreshToken.startsWith('mcr_')).toBe(true);
		expect(res.scope).toBe('mcp:read mcp:write');
		expect(res.expiresIn).toBeGreaterThan(0);

		const consent = await db
			.select()
			.from(oauthConsents)
			.where(
				and(eq(oauthConsents.userId, user.id), eq(oauthConsents.clientId, client.clientId))
			);
		expect(consent).toHaveLength(1);
	});

	it('rejects a wrong PKCE verifier', async () => {
		const { db, client, code } = await setup('pkce');
		await expect(
			grantAuthorizationCode(db, {
				code,
				redirectUri: 'https://app.example/cb',
				clientId: client.clientId,
				codeVerifier: 'the-wrong-verifier-0000000000000000000000',
			})
		).rejects.toMatchObject({ code: 'invalid_grant' });
	});

	it('rejects a redirect_uri mismatch', async () => {
		const { db, client, verifier, code } = await setup('redir');
		await expect(
			grantAuthorizationCode(db, {
				code,
				redirectUri: 'https://app.example/OTHER',
				clientId: client.clientId,
				codeVerifier: verifier,
			})
		).rejects.toMatchObject({ code: 'invalid_grant' });
	});

	it('rejects a second redemption of the same code (replay)', async () => {
		const { db, client, verifier, code } = await setup('replay');
		await grantAuthorizationCode(db, {
			code,
			redirectUri: 'https://app.example/cb',
			clientId: client.clientId,
			codeVerifier: verifier,
		});
		await expect(
			grantAuthorizationCode(db, {
				code,
				redirectUri: 'https://app.example/cb',
				clientId: client.clientId,
				codeVerifier: verifier,
			})
		).rejects.toMatchObject({ code: 'invalid_grant' });
	});

	it('rejects an expired code', async () => {
		const { db, client, verifier, code } = await setup('expired');
		await db
			.update(oauthAuthorizationCodes)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(oauthAuthorizationCodes.clientId, client.clientId));
		await expect(
			grantAuthorizationCode(db, {
				code,
				redirectUri: 'https://app.example/cb',
				clientId: client.clientId,
				codeVerifier: verifier,
			})
		).rejects.toMatchObject({ code: 'invalid_grant' });
	});

	it('rotates the refresh token and the new one works, old one is revoked', async () => {
		const { db, client, verifier, code } = await setup('rotate');
		const first = await grantAuthorizationCode(db, {
			code,
			redirectUri: 'https://app.example/cb',
			clientId: client.clientId,
			codeVerifier: verifier,
		});
		const rotated = await grantRefreshToken(db, {
			refreshToken: first.refreshToken,
			clientId: client.clientId,
		});
		expect(rotated.refreshToken).not.toBe(first.refreshToken);
		expect(rotated.accessToken).not.toBe(first.accessToken);

		// The new refresh token works again.
		const second = await grantRefreshToken(db, {
			refreshToken: rotated.refreshToken,
			clientId: client.clientId,
		});
		expect(second.refreshToken).toBeTruthy();
	});

	it('detects refresh-token reuse and revokes the whole family', async () => {
		const { db, user, client, verifier, code } = await setup('reuse');
		const first = await grantAuthorizationCode(db, {
			code,
			redirectUri: 'https://app.example/cb',
			clientId: client.clientId,
			codeVerifier: verifier,
		});
		// Rotate once → `first.refreshToken` is now revoked.
		await grantRefreshToken(db, {
			refreshToken: first.refreshToken,
			clientId: client.clientId,
		});

		// Present the OLD (revoked) refresh token again → reuse detected.
		await expect(
			grantRefreshToken(db, { refreshToken: first.refreshToken, clientId: client.clientId })
		).rejects.toMatchObject({ code: 'invalid_grant', context: { reuse: true } });

		// All access + refresh tokens for (user, client) are now revoked.
		const liveAccess = await db
			.select()
			.from(oauthAccessTokens)
			.where(
				and(
					eq(oauthAccessTokens.userId, user.id),
					eq(oauthAccessTokens.clientId, client.clientId),
					isNull(oauthAccessTokens.revokedAt)
				)
			);
		const liveRefresh = await db
			.select()
			.from(oauthRefreshTokens)
			.where(
				and(
					eq(oauthRefreshTokens.userId, user.id),
					eq(oauthRefreshTokens.clientId, client.clientId),
					isNull(oauthRefreshTokens.revokedAt)
				)
			);
		expect(liveAccess).toHaveLength(0);
		expect(liveRefresh).toHaveLength(0);
	});

	it('rejects a refresh token presented with the wrong client_id', async () => {
		const { db, client, verifier, code } = await setup('wrongclient');
		const first = await grantAuthorizationCode(db, {
			code,
			redirectUri: 'https://app.example/cb',
			clientId: client.clientId,
			codeVerifier: verifier,
		});
		await expect(
			grantRefreshToken(db, {
				refreshToken: first.refreshToken,
				clientId: 'some-other-client',
			})
		).rejects.toMatchObject({ code: 'invalid_grant' });
	});

	it('revokeToken revokes an access token and is idempotent for unknown tokens', async () => {
		const { db, client, verifier, code } = await setup('revoke');
		const tokens = await grantAuthorizationCode(db, {
			code,
			redirectUri: 'https://app.example/cb',
			clientId: client.clientId,
			codeVerifier: verifier,
		});
		const revoked = await revokeToken(db, tokens.accessToken);
		expect(revoked?.kind).toBe('access');
		expect(await revokeToken(db, 'mcp_unknown-token')).toBeNull();
	});

	it('TokenError carries an RFC error code', () => {
		expect(new TokenError('invalid_grant', 'x').code).toBe('invalid_grant');
	});
});
