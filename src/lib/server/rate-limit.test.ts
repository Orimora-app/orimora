/**
 * Integration tests for the rate-limit helpers introduced for F-01-012
 * (P1 — API-Key Brute-Force defense).
 *
 * The new helpers `peekRateLimit` (read-only) + `recordRateLimitHit`
 * (write-only) are the building blocks for "increment-on-failure" policies
 * where successful operations must NOT consume budget. Without this
 * pattern, every legitimate API call would eat into the same counter as
 * brute-force guesses and lock out the legitimate caller.
 *
 * Tests run against the real Redis configured in REDIS_URL (same setup as
 * the rest of the integration tests). Each test uses a unique key prefix
 * so reruns don't pollute the counter state.
 *
 * Additional unit tests near the bottom cover the F-03-012 `failClosed`
 * policy with a stubbed Redis client (no real Redis required).
 */
import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import { checkRateLimit, peekRateLimit, recordRateLimitHit } from './rate-limit';

describe('rate-limit helpers', () => {
	let prefix: string;

	beforeAll(async () => {
		prefix = `test-f01012-${Date.now()}-${Math.random().toString(36).slice(2)}`;

		// Warm up the lazy ioredis connection. The production module sets
		// `enableOfflineQueue: false` so commands sent before TCP-handshake
		// completion get rejected with "Stream isn't writeable" — fine for
		// production (we'd rather fail fast than queue indefinitely) but it
		// races test setup. Poll a no-op key until either Redis answers
		// successfully OR we hit a 2s ceiling. If Redis is genuinely down,
		// the tests will run anyway (fail-open path) and skip below.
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

	describe('peekRateLimit', () => {
		it('returns current=0 and allowed=true for a fresh key (no increment)', async () => {
			const key = `${prefix}:peek-fresh`;
			const peek = await peekRateLimit(key, { max: 5 });
			expect(peek.current).toBe(0);
			expect(peek.allowed).toBe(true);

			const peekAgain = await peekRateLimit(key, { max: 5 });
			expect(peekAgain.current).toBe(0);
		});

		it('reports current count after recordRateLimitHit (does NOT increment itself)', async () => {
			const key = `${prefix}:peek-after-record`;
			await recordRateLimitHit(key, 60);
			await recordRateLimitHit(key, 60);
			await recordRateLimitHit(key, 60);

			const peek = await peekRateLimit(key, { max: 5 });
			expect(peek.current).toBe(3);
			expect(peek.allowed).toBe(true);

			const peekAgain = await peekRateLimit(key, { max: 5 });
			expect(peekAgain.current).toBe(3);
		});

		it('returns allowed=false when current >= max', async () => {
			const key = `${prefix}:peek-overflow`;
			for (let i = 0; i < 5; i++) {
				await recordRateLimitHit(key, 60);
			}
			const peek = await peekRateLimit(key, { max: 5 });
			expect(peek.current).toBe(5);
			expect(peek.allowed).toBe(false);
		});
	});

	describe('recordRateLimitHit', () => {
		it('does not throw on first call (sets TTL via INCR + EXPIRE)', async () => {
			const key = `${prefix}:record-first`;
			await expect(recordRateLimitHit(key, 60)).resolves.toBeUndefined();
		});

		it('subsequent calls without first reset increment the counter', async () => {
			const key = `${prefix}:record-incr`;
			await recordRateLimitHit(key, 60);
			await recordRateLimitHit(key, 60);
			const peek = await peekRateLimit(key, { max: 100 });
			expect(peek.current).toBe(2);
		});
	});

	describe('integration: F-01-012 brute-force gate semantics', () => {
		it('legit caller (success path) does NOT consume the failure budget', async () => {
			const key = `${prefix}:brute-legit`;
			for (let i = 0; i < 100; i++) {
				const peek = await peekRateLimit(key, { max: 10 });
				expect(peek.allowed).toBe(true);
			}
			const peek = await peekRateLimit(key, { max: 10 });
			expect(peek.current).toBe(0);
		});

		it('brute-force scanner exhausts the budget and gets short-circuited', async () => {
			const key = `${prefix}:brute-scan`;
			for (let i = 0; i < 10; i++) {
				const peek = await peekRateLimit(key, { max: 10 });
				expect(peek.allowed).toBe(true);
				await recordRateLimitHit(key, 300);
			}
			const peek = await peekRateLimit(key, { max: 10 });
			expect(peek.current).toBe(10);
			expect(peek.allowed).toBe(false);
		});

		it('checkRateLimit (the legacy increment-on-call helper) is unaffected and still increments', async () => {
			const key = `${prefix}:legacy-check`;
			const r1 = await checkRateLimit(key, { max: 3, window: 60 });
			expect(r1.allowed).toBe(true);
			expect(r1.remaining).toBe(2);
			const r2 = await checkRateLimit(key, { max: 3, window: 60 });
			expect(r2.allowed).toBe(true);
			expect(r2.remaining).toBe(1);
			const r3 = await checkRateLimit(key, { max: 3, window: 60 });
			expect(r3.allowed).toBe(true);
			expect(r3.remaining).toBe(0);
			const r4 = await checkRateLimit(key, { max: 3, window: 60 });
			expect(r4.allowed).toBe(false);
		});
	});
});

/**
 * F-03-012 — fail-closed policy on Redis errors.
 *
 * Stubs `getRedis()` to throw so the catch-branch is executed without
 * needing a real Redis outage. Verifies the contract:
 *  - default (no `failClosed`) → allowed=true (legacy fail-OPEN, unchanged)
 *  - `failClosed: true` → allowed=false (security path)
 *  - the `peekRateLimit` helper follows the SAME policy
 */
describe('rate-limit failClosed policy (F-03-012)', () => {
	afterEach(() => {
		vi.doUnmock('./redis');
		vi.resetModules();
	});

	async function withRedisDown<T>(
		run: (mod: typeof import('./rate-limit')) => Promise<T>
	): Promise<T> {
		// Reset the module registry first so the next `import('./rate-limit')`
		// re-evaluates the module against the freshly mocked `./redis`. Without
		// reset, the top-of-file `import` keeps the un-mocked instance cached
		// and the doMock has zero effect (test then exercises the REAL Redis).
		vi.resetModules();
		vi.doMock('./redis', () => ({
			getRedis: () => {
				throw new Error('REDIS_DOWN_TEST');
			},
		}));
		const mod = await import('./rate-limit');
		return run(mod);
	}

	it('checkRateLimit defaults to fail-OPEN when Redis is down', async () => {
		await withRedisDown(async ({ checkRateLimit: limit }) => {
			const result = await limit('failopen-default', { max: 5 });
			expect(result.allowed).toBe(true);
			expect(result.remaining).toBe(5);
		});
	});

	it('checkRateLimit fails CLOSED when failClosed=true and Redis is down', async () => {
		await withRedisDown(async ({ checkRateLimit: limit }) => {
			const result = await limit('failclosed-key', { max: 5, failClosed: true });
			expect(result.allowed).toBe(false);
			expect(result.remaining).toBe(0);
		});
	});

	it('peekRateLimit defaults to fail-OPEN when Redis is down', async () => {
		await withRedisDown(async ({ peekRateLimit: peek }) => {
			const result = await peek('failopen-peek', { max: 5 });
			expect(result.allowed).toBe(true);
			expect(result.current).toBe(0);
		});
	});

	it('peekRateLimit fails CLOSED when failClosed=true and Redis is down', async () => {
		await withRedisDown(async ({ peekRateLimit: peek }) => {
			const result = await peek('failclosed-peek', { max: 5, failClosed: true });
			expect(result.allowed).toBe(false);
			// `current` is reported as `max` so callers that gate on
			// `current >= max` interpret it as "saturated".
			expect(result.current).toBe(5);
		});
	});
});
