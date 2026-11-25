import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { seedTestTeam, useTestTransaction } from '../../../../tests/helpers/db';
import {
	oauthClients,
	oauthAccessTokens,
	oauthRefreshTokens,
} from '#lib/server/db/schema/index.ts';
import type { DbOrTx } from '#lib/server/db/index.ts';

describe('OAuth data layer (Integration)', () => {
	const { getDb } = useTestTransaction();

	async function insertClient(db: DbOrTx, clientId: string) {
		const [c] = await db
			.insert(oauthClients)
			.values({
				clientId,
				clientName: 'Test App',
				redirectUris: ['https://example.com/cb', 'claude://callback'],
			})
			.returning();
		return c!;
	}

	it('stores a client with jsonb redirect_uris and defaults', async () => {
		const db = getDb();
		const c = await insertClient(db, 'cid-' + Date.now());
		expect(c.redirectUris).toEqual(['https://example.com/cb', 'claude://callback']);
		expect(c.scope).toBe('mcp:read mcp:write');
		expect(c.tokenEndpointAuthMethod).toBe('none');
	});

	it('rejects a non-"none" token_endpoint_auth_method (check constraint)', async () => {
		const db = getDb();
		// Wrap in a savepoint so the expected error doesn't poison the
		// file-level transaction (useTestTransaction shares one BEGIN/ROLLBACK).
		await expect(
			db.transaction(async (tx) =>
				tx.insert(oauthClients).values({
					clientId: 'cid-bad-' + Date.now(),
					clientName: 'Bad',
					redirectUris: ['https://example.com/cb'],
					tokenEndpointAuthMethod: 'client_secret_basic',
				})
			)
		).rejects.toThrow();
	});

	it('enforces unique client_id', async () => {
		const db = getDb();
		const cid = 'cid-dup-' + Date.now();
		await insertClient(db, cid);
		await expect(db.transaction(async (tx) => insertClient(tx, cid))).rejects.toThrow();
	});

	it('cascades token deletion when the client is removed', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('oauth-dl-' + Date.now(), db);
		const cid = 'cid-casc-' + Date.now();
		await insertClient(db, cid);

		await db.insert(oauthAccessTokens).values({
			tokenHash: 'h-' + Date.now(),
			tokenPrefix: 'mcp_abcd1234',
			clientId: cid,
			userId: user.id,
			teamId: team.id,
			scope: 'mcp:read',
			expiresAt: new Date(Date.now() + 3600_000),
		});
		await db.insert(oauthRefreshTokens).values({
			tokenHash: 'rh-' + Date.now(),
			clientId: cid,
			userId: user.id,
			teamId: team.id,
			scope: 'mcp:read',
			expiresAt: new Date(Date.now() + 86_400_000),
		});

		await db.delete(oauthClients).where(eq(oauthClients.clientId, cid));

		const at = await db
			.select()
			.from(oauthAccessTokens)
			.where(eq(oauthAccessTokens.clientId, cid));
		const rt = await db
			.select()
			.from(oauthRefreshTokens)
			.where(eq(oauthRefreshTokens.clientId, cid));
		expect(at).toHaveLength(0);
		expect(rt).toHaveLength(0);
	});
});
