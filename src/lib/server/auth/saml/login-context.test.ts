import { describe, it, expect, beforeAll } from 'vitest';
import { getRedis } from '#lib/server/redis.ts';
import { createSamlLoginContext, consumeSamlLoginContext } from './login-context';

/** Warm up the lazy ioredis connection (enableOfflineQueue=false races setup). */
async function warmRedis(): Promise<void> {
	const deadline = Date.now() + 3000;
	while (Date.now() < deadline) {
		try {
			await getRedis().ping();
			return;
		} catch {
			await new Promise((r) => setTimeout(r, 50));
		}
	}
}

describe('SAML login context (E2.2 stage b)', () => {
	beforeAll(warmRedis);

	it('round-trips provider id + next and is single-use', async () => {
		const token = await createSamlLoginContext({ providerId: 'prov-123', next: '/home' });
		expect(token.length).toBeLessThan(80); // RelayState size budget

		const ctx = await consumeSamlLoginContext(token);
		expect(ctx).toEqual({ providerId: 'prov-123', next: '/home' });

		// Second consume returns null (token was deleted).
		expect(await consumeSamlLoginContext(token)).toBeNull();
	});

	it('returns null for unknown/empty tokens', async () => {
		expect(await consumeSamlLoginContext('')).toBeNull();
		expect(await consumeSamlLoginContext('does-not-exist')).toBeNull();
	});
});
