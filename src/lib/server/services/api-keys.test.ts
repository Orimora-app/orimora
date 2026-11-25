import { describe, it, expect, beforeAll, beforeEach, vi, afterEach } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import {
	createApiKey,
	listApiKeys,
	revokeApiKey,
	setApiKeyRestrictedMode,
	validateApiKey,
	validateScopes,
	hasScope,
	__resetApiKeyThrottleForTests,
} from './api-keys';
import { apiKeys } from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { eq } from 'drizzle-orm';

describe('API Keys Service (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('apikeys-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	describe('createApiKey', () => {
		it('returns a raw token with kb_ prefix', async () => {
			const db = getDb();
			const key = await createApiKey(db, userId, teamId, 'Test Key');
			expect(key.token).toMatch(/^kb_[0-9a-f]{64}$/);
			expect(key.keyPrefix).toBe(key.token.slice(0, 10));
			expect(key.name).toBe('Test Key');
		});

		it('uses default scopes (read, write) when none provided', async () => {
			const db = getDb();
			const key = await createApiKey(db, userId, teamId, 'Default Scopes');
			expect(key.scopes).toEqual(['read', 'write']);
		});

		it('accepts custom scopes', async () => {
			const db = getDb();
			const key = await createApiKey(db, userId, teamId, 'Read Only', ['read']);
			expect(key.scopes).toEqual(['read']);
		});

		it('accepts all scopes including admin', async () => {
			const db = getDb();
			const key = await createApiKey(db, userId, teamId, 'Full Access', [
				'read',
				'write',
				'admin',
			]);
			expect(key.scopes).toEqual(['read', 'write', 'admin']);
		});
	});

	describe('listApiKeys', () => {
		it('lists active (non-revoked) keys for the user with scopes', async () => {
			const db = getDb();
			await createApiKey(db, userId, teamId, 'Key A');
			await createApiKey(db, userId, teamId, 'Key B', ['read']);
			const keys = await listApiKeys(db, userId, teamId);
			expect(keys.length).toBeGreaterThanOrEqual(2);
			for (const key of keys) {
				expect(Array.isArray(key.scopes)).toBe(true);
				expect(key.scopes.length).toBeGreaterThanOrEqual(1);
			}
		});
	});

	describe('validateApiKey', () => {
		it('validates a valid token and returns userId, teamId, and scopes', async () => {
			const db = getDb();
			const created = await createApiKey(db, userId, teamId, 'Validate Me', ['read']);
			const result = await validateApiKey(db, created.token);
			expect(result).not.toBeNull();
			expect(result?.userId).toBe(userId);
			expect(result?.teamId).toBe(teamId);
			expect(result?.scopes).toEqual(['read']);
		});

		it('returns null for a wrong token', async () => {
			const db = getDb();
			expect(await validateApiKey(db, 'kb_' + 'a'.repeat(64))).toBeNull();
		});

		it('returns null for a non-kb_ prefix', async () => {
			const db = getDb();
			expect(await validateApiKey(db, 'invalid_token')).toBeNull();
		});

		it('rejects a key whose owner is suspended (A3-H-4)', async () => {
			const db = getDb();
			const { users } = await import('#lib/server/db/schema/index.ts');
			// Dedicated user so suspending it does not affect the shared seed user.
			const [u] = await db
				.insert(users)
				.values({
					email: `susp-${Date.now()}@example.com`,
					name: 'Suspended',
					teamId,
					isSystemAdmin: false,
				})
				.returning();
			const created = await createApiKey(db, u!.id, teamId, 'Suspended Owner Key');
			expect(await validateApiKey(db, created.token)).not.toBeNull();

			await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, u!.id));
			expect(await validateApiKey(db, created.token)).toBeNull();
		});
	});

	/**
	 * F-01-015: in-memory throttle keeps `lastUsedAt` writes at ≤ 1 / min
	 * per key so polling MCP clients don't hot-spot the table.
	 */
	describe('validateApiKey — F-01-015 lastUsedAt throttle', () => {
		beforeEach(() => {
			__resetApiKeyThrottleForTests();
		});
		afterEach(() => {
			vi.useRealTimers();
		});

		async function readLastUsedAt(db: ReturnType<typeof getDb>, id: string) {
			const [row] = await db
				.select({ lastUsedAt: apiKeys.lastUsedAt })
				.from(apiKeys)
				.where(eq(apiKeys.id, id))
				.limit(1);
			return row?.lastUsedAt ?? null;
		}

		it('writes lastUsedAt on the first validate', async () => {
			const db = getDb();
			const created = await createApiKey(db, userId, teamId, 'Throttle First');
			await validateApiKey(db, created.token);
			// Drizzle fire-and-forget — give the catch-chain a microtask to flush.
			await new Promise((r) => setTimeout(r, 50));
			const t = await readLastUsedAt(db, created.id);
			expect(t).not.toBeNull();
		});

		it('does NOT write lastUsedAt on a second validate within 60 s', async () => {
			const db = getDb();
			const created = await createApiKey(db, userId, teamId, 'Throttle Second');
			await validateApiKey(db, created.token);
			await new Promise((r) => setTimeout(r, 50));
			const t1 = await readLastUsedAt(db, created.id);
			expect(t1).not.toBeNull();

			// Second call immediately — throttle MUST suppress the UPDATE.
			await validateApiKey(db, created.token);
			await new Promise((r) => setTimeout(r, 50));
			const t2 = await readLastUsedAt(db, created.id);
			expect(t2?.getTime()).toBe(t1?.getTime());
		});

		it('writes lastUsedAt again after the throttle window passes', async () => {
			const db = getDb();
			const created = await createApiKey(db, userId, teamId, 'Throttle Window');
			await validateApiKey(db, created.token);
			await new Promise((r) => setTimeout(r, 50));
			const t1 = (await readLastUsedAt(db, created.id))?.getTime();

			// Advance Date.now by 61 seconds — past the 60 s throttle window.
			const realNow = Date.now();
			vi.useFakeTimers({ shouldAdvanceTime: true, now: realNow + 61_000 });

			await validateApiKey(db, created.token);
			await new Promise((r) => setTimeout(r, 50));
			const t2 = (await readLastUsedAt(db, created.id))?.getTime();
			expect(t2).toBeGreaterThan(t1 ?? 0);
		});
	});

	describe('revokeApiKey', () => {
		it('revokes a key so it no longer validates', async () => {
			const db = getDb();
			const created = await createApiKey(db, userId, teamId, 'Revoke Me');
			expect(await revokeApiKey(db, created.id, userId, teamId)).toBe(true);
			expect(await validateApiKey(db, created.token)).toBeNull();
		});

		it('returns false for a non-existent key', async () => {
			const db = getDb();
			expect(
				await revokeApiKey(db, '00000000-0000-0000-0000-000000000000', userId, teamId)
			).toBe(false);
		});
	});

	describe('validateScopes', () => {
		it('returns true for valid scopes', () => {
			expect(validateScopes(['read'])).toBe(true);
			expect(validateScopes(['read', 'write'])).toBe(true);
			expect(validateScopes(['read', 'write', 'admin'])).toBe(true);
		});

		it('returns false for invalid scopes', () => {
			expect(validateScopes(['invalid'])).toBe(false);
			expect(validateScopes(['read', 'superadmin'])).toBe(false);
		});

		it('returns true for empty array', () => {
			expect(validateScopes([])).toBe(true);
		});
	});

	describe('hasScope', () => {
		it('returns true when scope is present', () => {
			const key = {
				id: 'k1',
				userId: 'u1',
				teamId: 't1',
				scopes: ['read', 'write'] as const,
				restrictedMode: false,
				publishedOnly: false,
			};
			expect(hasScope(key, 'read')).toBe(true);
			expect(hasScope(key, 'write')).toBe(true);
		});

		it('returns false when scope is missing', () => {
			const key = {
				id: 'k1',
				userId: 'u1',
				teamId: 't1',
				scopes: ['read'] as const,
				restrictedMode: false,
				publishedOnly: false,
			};
			expect(hasScope(key, 'write')).toBe(false);
			expect(hasScope(key, 'admin')).toBe(false);
		});
	});

	describe('dual-key rotation (E5.2 — API_KEY_SECRET_PREVIOUS)', () => {
		it('accepts a key hashed under the previous secret only while it is configured', async () => {
			const db = getDb();
			// config's props are readonly to app code; tests may override them.
			const cfg = config as { apiKeySecret: string; apiKeySecretPrevious: string };
			const origSecret = cfg.apiKeySecret;
			const origPrevious = cfg.apiKeySecretPrevious;
			try {
				// 1. Issue a key under the OLD secret.
				cfg.apiKeySecret = 'a'.repeat(64);
				const { token } = await createApiKey(db, userId, teamId, 'Rotating Key');

				// 2. Switch to the NEW secret with OLD kept as previous.
				cfg.apiKeySecret = 'b'.repeat(64);
				cfg.apiKeySecretPrevious = 'a'.repeat(64);
				const stillValid = await validateApiKey(db, token);
				expect(stillValid).not.toBeNull();
				expect(stillValid?.teamId).toBe(teamId);

				// 3. Drop the previous secret → the old-hashed key no longer validates.
				cfg.apiKeySecretPrevious = '';
				expect(await validateApiKey(db, token)).toBeNull();
			} finally {
				cfg.apiKeySecret = origSecret;
				cfg.apiKeySecretPrevious = origPrevious;
			}
		});
	});
});

describe('setApiKeyRestrictedMode (route-layer write moved into the service)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('apikeys-rm-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	it('flips restrictedMode for the owning user', async () => {
		const db = getDb();
		const key = await createApiKey(db, userId, teamId, 'RM Key');
		const flipped = await setApiKeyRestrictedMode(db, key.id, userId, true);
		expect(flipped).toBe(true);
		const [row] = await db
			.select({ restrictedMode: apiKeys.restrictedMode })
			.from(apiKeys)
			.where(eq(apiKeys.id, key.id))
			.limit(1);
		expect(row?.restrictedMode).toBe(true);
	});

	it('returns false for an unknown key id', async () => {
		const db = getDb();
		const res = await setApiKeyRestrictedMode(
			db,
			'00000000-0000-4000-8000-0000000000dd',
			userId,
			true
		);
		expect(res).toBe(false);
	});
});
