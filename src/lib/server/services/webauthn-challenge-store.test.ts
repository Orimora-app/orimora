/**
 * Integration tests for the Redis-backed WebAuthn challenge store
 * introduced for F-01-007 (P1 — multi-instance scaling) + F-01-014
 * (P2 — memory-leak via missed cleanup, automatically resolved by the
 * Redis migration).
 *
 * The migration changed three production-relevant guarantees:
 *
 *  1. **Process-shared storage** — `setChallenge` on instance A is
 *     readable from instance B. Verified indirectly by sharing one
 *     process-wide Redis client across both calls and confirming
 *     round-trip semantics.
 *  2. **Atomic one-time consume** — `consumeChallenge` uses GETDEL, so
 *     two concurrent requests for the same key get exactly one
 *     non-null result. This is the same shape as the magic-link race
 *     fix (F-01-009) and is critical for replay protection.
 *  3. **Fail-closed on Redis-down** — if Redis throws, the helpers
 *     surface `WebAuthnStoreUnavailable` instead of silently returning
 *     null. The 4 route callers map that to a 5xx and refuse the
 *     WebAuthn flow.
 *
 * Tests run against the real Redis configured in REDIS_URL. Each test
 * uses a unique key namespace so reruns don't pollute state.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import {
	setChallenge,
	consumeChallenge,
	WebAuthnStoreUnavailable,
} from './webauthn-challenge-store';
import { peekRateLimit, recordRateLimitHit } from '#lib/server/rate-limit.ts';
import { getRedis, __setRedisForTests } from '#lib/server/redis.ts';
import Redis from 'ioredis';

describe('WebAuthn challenge store (Redis-backed, F-01-007 + F-01-014)', () => {
	let prefix: string;

	beforeAll(async () => {
		prefix = `test-f01007-${Date.now()}-${Math.random().toString(36).slice(2)}`;

		// Same warmup pattern as rate-limit.test.ts: ioredis is configured
		// with `enableOfflineQueue: false`, so commands fired before the TCP
		// handshake completes get rejected. Poll a no-op key until Redis
		// answers; bail after 2s and let the actual tests surface the
		// failure with proper context.
		const deadline = Date.now() + 2000;
		while (Date.now() < deadline) {
			const peek = await peekRateLimit(`${prefix}:warmup`, { max: 1 });
			if (peek.current === 0) {
				await recordRateLimitHit(`${prefix}:warmup-probe`, 5);
				const verify = await peekRateLimit(`${prefix}:warmup-probe`, { max: 1 });
				if (verify.current === 1) return;
			}
			await new Promise((r) => setTimeout(r, 50));
		}
	});

	describe('setChallenge + consumeChallenge round-trip', () => {
		it('stores a challenge and returns it on first consume', async () => {
			const key = `${prefix}:roundtrip`;
			const challenge = 'challenge-value-abc123';

			await setChallenge(key, challenge);
			const got = await consumeChallenge(key);

			expect(got).toBe(challenge);
		});

		it('returns null on a fresh key (no entry stored)', async () => {
			const key = `${prefix}:never-set`;
			const got = await consumeChallenge(key);
			expect(got).toBeNull();
		});

		it('overwrites a previous value when setChallenge is called twice (last-writer wins, plus TTL refresh)', async () => {
			const key = `${prefix}:overwrite`;
			await setChallenge(key, 'first-challenge');
			await setChallenge(key, 'second-challenge');

			const got = await consumeChallenge(key);
			expect(got).toBe('second-challenge');
		});
	});

	describe('one-time-use semantics (replay protection)', () => {
		it('returns null on the second consume after a successful first consume', async () => {
			const key = `${prefix}:onetime`;
			await setChallenge(key, 'one-time-challenge');

			const first = await consumeChallenge(key);
			const second = await consumeChallenge(key);

			expect(first).toBe('one-time-challenge');
			expect(second).toBeNull();
		});

		it('atomic GETDEL: 10 concurrent consumes on the same key yield exactly one non-null result', async () => {
			// Smoking-gun test for the F-01-009-style race protection.
			// Without atomicity (e.g. SELECT-then-DELETE), all 10 reads could
			// observe the value before any deletes commit, returning the
			// challenge to multiple parallel verify requests and breaking
			// replay protection.
			const key = `${prefix}:race`;
			await setChallenge(key, 'race-challenge');

			const results = await Promise.all(
				Array.from({ length: 10 }, () => consumeChallenge(key))
			);
			const successes = results.filter((r) => r === 'race-challenge');
			const nulls = results.filter((r) => r === null);

			expect(successes.length).toBe(1);
			expect(nulls.length).toBe(9);
		});

		it('isolates keys: consuming one key does not invalidate a different key', async () => {
			const keyA = `${prefix}:isolate-a`;
			const keyB = `${prefix}:isolate-b`;
			await setChallenge(keyA, 'challenge-a');
			await setChallenge(keyB, 'challenge-b');

			const a = await consumeChallenge(keyA);
			const b = await consumeChallenge(keyB);

			expect(a).toBe('challenge-a');
			expect(b).toBe('challenge-b');
		});
	});

	describe('TTL behaviour', () => {
		it('persists the entry well beyond a few seconds (smoke check that EX is set, not zero)', async () => {
			// We don't wait the full 5 minutes; we just confirm the key is
			// present after a short delay. A bug like accidentally setting
			// EX 0 would expire the key immediately and break this test.
			const key = `${prefix}:ttl-smoke`;
			await setChallenge(key, 'ttl-challenge');
			await new Promise((r) => setTimeout(r, 200));
			const got = await consumeChallenge(key);
			expect(got).toBe('ttl-challenge');
		});
	});

	describe('fail-closed on Redis errors (F-01-007 hardening)', () => {
		// We swap the cached client for a deliberately-broken one for this
		// scope, then restore. This proves both helpers translate
		// connection errors into `WebAuthnStoreUnavailable` instead of
		// silently returning null/void — the latter would let the route
		// proceed with no challenge verification (replay vulnerability).
		let realClient: Redis | null;
		let brokenClient: Redis;

		beforeAll(() => {
			realClient = getRedis();
			brokenClient = new Redis('redis://127.0.0.1:1', {
				enableOfflineQueue: false,
				maxRetriesPerRequest: 0,
				retryStrategy: () => null,
				lazyConnect: true,
			});
			brokenClient.on('error', () => {});
		});

		it('setChallenge throws WebAuthnStoreUnavailable when Redis is unreachable', async () => {
			__setRedisForTests(brokenClient);
			try {
				await expect(setChallenge(`${prefix}:fail-set`, 'x')).rejects.toBeInstanceOf(
					WebAuthnStoreUnavailable
				);
			} finally {
				__setRedisForTests(realClient);
			}
		});

		it('consumeChallenge throws WebAuthnStoreUnavailable when Redis is unreachable', async () => {
			__setRedisForTests(brokenClient);
			try {
				await expect(consumeChallenge(`${prefix}:fail-get`)).rejects.toBeInstanceOf(
					WebAuthnStoreUnavailable
				);
			} finally {
				__setRedisForTests(realClient);
			}
		});
	});
});
