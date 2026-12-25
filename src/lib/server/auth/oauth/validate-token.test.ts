import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import { oauthAccessTokens } from '#lib/server/db/schema/index.ts';
import { registerClient } from './client-registration';
import { issueAuthorizationCode } from './authorize';
import { grantAuthorizationCode, revokeToken } from './token';
import { validateOAuthAccessToken } from './validate-token';

describe('oauth/validate-token (Integration)', () => {
	const { getDb } = useTestTransaction();

	async function mintToken(seed: string, scope = 'mcp:read mcp:write') {
		const db = getDb();
		const { team, user } = await seedTestTeam('oauth-val-' + seed, db);
		const client = await registerClient(db, {
			clientName: 'Val ' + seed,
			redirectUris: ['https://app.example/cb'],
			scope,
		});
		const verifier = `verifier-${seed}-0123456789-0123456789-0123456789`;
		const challenge = createHash('sha256').update(verifier).digest('base64url');
		const code = await issueAuthorizationCode(db, {
			client,
			userId: user.id,
			teamId: team.id,
			redirectUri: 'https://app.example/cb',
			scope,
			codeChallenge: challenge,
		});
		const tokens = await grantAuthorizationCode(db, {
			code,
			redirectUri: 'https://app.example/cb',
			clientId: client.clientId,
			codeVerifier: verifier,
		});
		return { db, team, user, tokens, client };
	}

	it('validates a live access token into the ValidatedApiKey shape', async () => {
		const { db, team, user, tokens, client } = await mintToken('ok');
		const auth = await validateOAuthAccessToken(db, tokens.accessToken);
		expect(auth).not.toBeNull();
		expect(auth!.oauthClientId).toBe(client.clientId);
		expect(auth!.userId).toBe(user.id);
		expect(auth!.teamId).toBe(team.id);
		expect(auth!.restrictedMode).toBe(false);
		expect([...auth!.scopes].sort()).toEqual(['read', 'write']);
	});

	it('maps mcp:read to a read-only scope array', async () => {
		const { db, tokens } = await mintToken('readonly', 'mcp:read');
		const auth = await validateOAuthAccessToken(db, tokens.accessToken);
		expect([...auth!.scopes]).toEqual(['read']);
	});

	it('returns null for a non-mcp_ token (falls through to the API-key path)', async () => {
		const { db } = await mintToken('prefix');
		expect(await validateOAuthAccessToken(db, 'kb_something')).toBeNull();
	});

	it('returns null for a revoked token', async () => {
		const { db, tokens } = await mintToken('revoked');
		await revokeToken(db, tokens.accessToken);
		expect(await validateOAuthAccessToken(db, tokens.accessToken)).toBeNull();
	});

	it('returns null for an expired token', async () => {
		const { db, tokens } = await mintToken('expired');
		// Expire every access token (the test team has exactly one).
		await db.update(oauthAccessTokens).set({ expiresAt: new Date(Date.now() - 1000) });
		expect(await validateOAuthAccessToken(db, tokens.accessToken)).toBeNull();
	});

	it('returns null for a wrong audience (confused-deputy guard)', async () => {
		const { db, tokens } = await mintToken('audience');
		await db.update(oauthAccessTokens).set({ audience: 'api' });
		expect(await validateOAuthAccessToken(db, tokens.accessToken)).toBeNull();
	});

	it('returns null for an unknown token', async () => {
		const { db } = await mintToken('unknown');
		expect(await validateOAuthAccessToken(db, 'mcp_does-not-exist')).toBeNull();
	});
});
