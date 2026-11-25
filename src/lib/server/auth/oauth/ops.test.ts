import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import {
	oauthAuthorizationCodes,
	oauthAccessTokens,
	oauthRefreshTokens,
} from '#lib/server/db/schema/index.ts';
import { registerClient } from './client-registration';
import { issueAuthorizationCode } from './authorize';
import { grantAuthorizationCode } from './token';
import { purgeExpiredOAuthRecords } from './cleanup';
import { listAuthorizedApps, revokeAuthorizedApp } from './consents-admin';

describe('oauth/ops (Integration)', () => {
	const { getDb } = useTestTransaction();

	async function mint(seed: string) {
		const db = getDb();
		const { team, user } = await seedTestTeam('oauth-ops-' + seed, db);
		const client = await registerClient(db, {
			clientName: 'Ops ' + seed,
			redirectUris: ['https://app.example/cb'],
		});
		const verifier = `verifier-${seed}-0123456789-0123456789-0123456789`;
		const challenge = createHash('sha256').update(verifier).digest('base64url');
		const code = await issueAuthorizationCode(db, {
			client,
			userId: user.id,
			teamId: team.id,
			redirectUri: 'https://app.example/cb',
			scope: 'mcp:read mcp:write',
			codeChallenge: challenge,
		});
		const tokens = await grantAuthorizationCode(db, {
			code,
			redirectUri: 'https://app.example/cb',
			clientId: client.clientId,
			codeVerifier: verifier,
		});
		return { db, team, user, client, tokens };
	}

	describe('purgeExpiredOAuthRecords', () => {
		it('deletes long-expired records, keeps fresh ones', async () => {
			const { db, team, user, client } = await mint('purge');
			const past = (ms: number) => new Date(Date.now() - ms);

			// A long-expired auth code (8 days) and a fresh one.
			await db.insert(oauthAuthorizationCodes).values({
				codeHash: 'old-' + Date.now(),
				clientId: client.clientId,
				userId: user.id,
				teamId: team.id,
				redirectUri: 'https://app.example/cb',
				scope: 'mcp:read',
				codeChallenge: 'c',
				expiresAt: past(8 * 24 * 3600_000),
			});
			// Long-expired access token (8 days past expiry).
			await db.insert(oauthAccessTokens).values({
				tokenHash: 'old-at-' + Date.now(),
				tokenPrefix: 'mcp_x',
				clientId: client.clientId,
				userId: user.id,
				teamId: team.id,
				scope: 'mcp:read',
				expiresAt: past(8 * 24 * 3600_000),
			});
			// Long-expired refresh token (31 days past expiry).
			await db.insert(oauthRefreshTokens).values({
				tokenHash: 'old-rt-' + Date.now(),
				clientId: client.clientId,
				userId: user.id,
				teamId: team.id,
				scope: 'mcp:read',
				expiresAt: past(31 * 24 * 3600_000),
			});

			const result = await purgeExpiredOAuthRecords(db);
			expect(result.authCodes).toBeGreaterThanOrEqual(1);
			expect(result.accessTokens).toBeGreaterThanOrEqual(1);
			expect(result.refreshTokens).toBeGreaterThanOrEqual(1);

			// The fresh tokens from mint() survive (their expiry is in the future).
			const liveAccess = await db
				.select()
				.from(oauthAccessTokens)
				.where(eq(oauthAccessTokens.clientId, client.clientId));
			expect(liveAccess.length).toBeGreaterThanOrEqual(1);
		});
	});

	describe('authorized apps', () => {
		it('lists a granted app and revoking cascades to its tokens', async () => {
			const { db, user, client } = await mint('apps');
			const apps = await listAuthorizedApps(db, user.id);
			expect(apps).toHaveLength(1);
			expect(apps[0]!.clientId).toBe(client.clientId);
			expect(apps[0]!.scope).toBe('mcp:read mcp:write');

			const ok = await revokeAuthorizedApp(db, user.id, client.clientId);
			expect(ok).toBe(true);

			// Consent gone from the list…
			expect(await listAuthorizedApps(db, user.id)).toHaveLength(0);
			// …and all tokens revoked.
			const liveAccess = await db
				.select()
				.from(oauthAccessTokens)
				.where(
					and(eq(oauthAccessTokens.userId, user.id), isNull(oauthAccessTokens.revokedAt))
				);
			const liveRefresh = await db
				.select()
				.from(oauthRefreshTokens)
				.where(
					and(
						eq(oauthRefreshTokens.userId, user.id),
						isNull(oauthRefreshTokens.revokedAt)
					)
				);
			expect(liveAccess).toHaveLength(0);
			expect(liveRefresh).toHaveLength(0);
		});
	});
});
