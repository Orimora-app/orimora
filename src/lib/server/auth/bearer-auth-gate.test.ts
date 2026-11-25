/**
 * TA-04: wiring tests for the Bearer-token brute-force gates. The rate-limit
 * primitives are covered in rate-limit.test.ts; this verifies the orchestration
 * that previously lived (untested) inside hooks.server.ts:
 *
 *   - a valid token authenticates and does NOT consume the failure budget,
 *   - every rejected attempt bumps the per-IP counter,
 *   - once the budget is spent the DB lookup is SKIPPED (throttled), even for a
 *     would-be-valid token.
 *
 * Uses the real Redis (rate-limit backing store) + a transactional test DB. Each
 * test uses a unique client IP so the shared Redis counters never collide.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { createApiKey } from '#lib/server/services/api-keys.ts';
import { createScimToken } from '#lib/server/services/scim-tokens.ts';
import { userRepository } from '#lib/server/repositories/userRepository.ts';
import { peekRateLimit } from '#lib/server/rate-limit.ts';
import { resolveApiKeyAuth, resolveScimTokenAuth, BEARER_FAIL_LIMIT } from './bearer-auth-gate';

let ipCounter = 0;
function uniqueIp(): string {
	ipCounter += 1;
	// Deterministic-enough uniqueness across the shared Redis store.
	return `198.51.${(ipCounter >> 8) & 0xff}.${ipCounter & 0xff}-${Date.now()}`;
}

describe('resolveApiKeyAuth — brute-force gate wiring (TA-04)', () => {
	const { getDb } = useTestTransaction();

	beforeAll(async () => {
		// Warm the lazy Redis connection once (enableOfflineQueue is on under test,
		// so this is belt-and-suspenders rather than strictly required).
		await peekRateLimit(`bearer-gate-warmup-${Date.now()}`, { max: 1 });
	});

	it('authenticates a valid key and does NOT consume the failure budget', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('gate-ok-' + Date.now(), db);
		const { token } = await createApiKey(db, user.id, team.id, 'k');
		const ip = uniqueIp();

		const outcome = await resolveApiKeyAuth(db, token, ip);
		expect(outcome.throttled).toBe(false);
		expect(outcome.user?.id).toBe(user.id);
		expect(outcome.apiKey?.userId).toBe(user.id);

		// The success path must not bump the per-IP failure counter.
		const peek = await peekRateLimit(`apikey-fail:ip:${ip}`, { max: BEARER_FAIL_LIMIT });
		expect(peek.current).toBe(0);
	});

	it('rejects an invalid token and records a failure', async () => {
		const db = getDb();
		await seedTestTeam('gate-bad-' + Date.now(), db);
		const ip = uniqueIp();

		const outcome = await resolveApiKeyAuth(db, 'kb_deadbeef_not_a_real_key', ip);
		expect(outcome.user).toBeNull();
		expect(outcome.throttled).toBe(false);

		const peek = await peekRateLimit(`apikey-fail:ip:${ip}`, { max: BEARER_FAIL_LIMIT });
		expect(peek.current).toBe(1);
	});

	it('rejects a suspended owner’s key and records a failure (off-boarding)', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('gate-susp-' + Date.now(), db);
		const { token } = await createApiKey(db, user.id, team.id, 'k');
		await userRepository.update(
			db,
			{ id: user.id, teamId: team.id },
			{ suspendedAt: new Date() }
		);
		const ip = uniqueIp();

		const outcome = await resolveApiKeyAuth(db, token, ip);
		expect(outcome.user).toBeNull();

		const peek = await peekRateLimit(`apikey-fail:ip:${ip}`, { max: BEARER_FAIL_LIMIT });
		expect(peek.current).toBe(1);
	});

	it('throttles after the failure limit and SKIPS the DB lookup for a valid token', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('gate-throttle-' + Date.now(), db);
		const { token } = await createApiKey(db, user.id, team.id, 'k');
		const ip = uniqueIp();

		// Exhaust the budget with invalid tokens from this IP.
		for (let i = 0; i < BEARER_FAIL_LIMIT; i += 1) {
			await resolveApiKeyAuth(db, 'kb_invalid_scan_attempt', ip);
		}

		// Even the genuinely valid token is now short-circuited (no DB lookup).
		const outcome = await resolveApiKeyAuth(db, token, ip);
		expect(outcome.throttled).toBe(true);
		expect(outcome.user).toBeNull();
	});
});

describe('resolveScimTokenAuth — brute-force gate wiring (TA-04)', () => {
	const { getDb } = useTestTransaction();

	it('authenticates a valid SCIM token without consuming the budget', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('scimgate-ok-' + Date.now(), db);
		const { token } = await createScimToken(db, team.id, 'tok', user.id);
		const ip = uniqueIp();

		const outcome = await resolveScimTokenAuth(db, token, ip);
		expect(outcome.throttled).toBe(false);
		expect(outcome.scimToken?.teamId).toBe(team.id);

		const peek = await peekRateLimit(`scim-fail:ip:${ip}`, { max: BEARER_FAIL_LIMIT });
		expect(peek.current).toBe(0);
	});

	it('rejects an invalid SCIM token and records a failure', async () => {
		const db = getDb();
		await seedTestTeam('scimgate-bad-' + Date.now(), db);
		const ip = uniqueIp();

		const outcome = await resolveScimTokenAuth(db, 'scim_not_a_real_token', ip);
		expect(outcome.scimToken).toBeNull();

		const peek = await peekRateLimit(`scim-fail:ip:${ip}`, { max: BEARER_FAIL_LIMIT });
		expect(peek.current).toBe(1);
	});

	it('throttles after the failure limit and skips the DB lookup', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('scimgate-throttle-' + Date.now(), db);
		const { token } = await createScimToken(db, team.id, 'tok', user.id);
		const ip = uniqueIp();

		for (let i = 0; i < BEARER_FAIL_LIMIT; i += 1) {
			await resolveScimTokenAuth(db, 'scim_invalid', ip);
		}

		const outcome = await resolveScimTokenAuth(db, token, ip);
		expect(outcome.throttled).toBe(true);
		expect(outcome.scimToken).toBeNull();
	});
});
