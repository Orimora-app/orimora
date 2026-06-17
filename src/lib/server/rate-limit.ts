import { getRedis } from './redis';
import { logger } from './logger';

const WINDOW_SECONDS = 60;

export interface RateLimitOptions {
	/** Max requests per window */
	max: number;
	/** Window duration in seconds (default: 60) */
	window?: number;
	/**
	 * Behaviour when Redis is unreachable (closes F-03-012).
	 *
	 *  - `false` (default): **fail-OPEN** — return `allowed: true`. Use for
	 *    pure operational throttles where availability matters more than
	 *    strict enforcement (e.g. global `/api/*` quota — losing the
	 *    counter for a few seconds is preferable to failing every API call).
	 *  - `true`: **fail-CLOSED** — return `allowed: false`. MUST be set on
	 *    security-critical endpoints (auth, magic-link, OAuth, passkeys)
	 *    and cost-bound endpoints (AI/LLM): without throttling, brute-force
	 *    + cost-exhaustion attacks become trivial. The route should map
	 *    `allowed=false` from a fail-closed limiter to **503** (not 429),
	 *    and the operator's monitoring should alert on the dedicated
	 *    "Rate limiter Redis unavailable (fail-closed)" log.
	 */
	failClosed?: boolean;
}

/**
 * Sliding window counter via Redis INCR + EXPIRE.
 *
 * Default policy on Redis-down is **fail-open** (legacy behaviour). Pass
 * `failClosed: true` for security-critical / cost-bound endpoints — see
 * `RateLimitOptions.failClosed` for the full policy contract.
 */
export async function checkRateLimit(
	key: string,
	options: RateLimitOptions
): Promise<{ allowed: boolean; remaining: number }> {
	const window = options.window ?? WINDOW_SECONDS;

	try {
		const redis = getRedis();
		const count = await redis.incr(`rl:${key}`);
		if (count === 1) {
			await redis.expire(`rl:${key}`, window);
		}
		const remaining = Math.max(0, options.max - count);
		return { allowed: count <= options.max, remaining };
	} catch (err) {
		const failClosed = options.failClosed === true;
		const errorMessage = err instanceof Error ? err.message : String(err);
		// Use logger.error for fail-closed so monitoring/alerting picks it up
		// (an unreachable Redis on an auth/AI endpoint takes the surface OFFLINE
		// for those callers — operators MUST notice). Fail-open stays at warn.
		if (failClosed) {
			logger.error('Rate limiter Redis unavailable (fail-closed)', {
				key,
				error: errorMessage,
			});
			return { allowed: false, remaining: 0 };
		}
		logger.warn('Rate limiter Redis unavailable, failing open', {
			key,
			error: errorMessage,
		});
		return { allowed: true, remaining: options.max };
	}
}

/**
 * Read-only view of a rate-limit counter — does NOT increment. Used for
 * "increment-on-failure" patterns where we don't want successful operations
 * to consume budget (e.g. F-01-012 API-key brute-force defense: a legit
 * call with a valid token must not eat into the same counter as guesses).
 *
 * Pair with `recordRateLimitHit(key, windowSec)` to bump the counter on
 * each rejected attempt.
 *
 * On Redis-down: defaults to fail-OPEN (`allowed: true`). Pass
 * `failClosed: true` for the same security policy as `checkRateLimit`.
 */
export async function peekRateLimit(
	key: string,
	options: RateLimitOptions
): Promise<{ allowed: boolean; current: number }> {
	try {
		const redis = getRedis();
		const raw = await redis.get(`rl:${key}`);
		const current = raw ? Number(raw) : 0;
		return { allowed: current < options.max, current };
	} catch (err) {
		const failClosed = options.failClosed === true;
		const errorMessage = err instanceof Error ? err.message : String(err);
		if (failClosed) {
			logger.error('Rate limiter Redis unavailable (peek, fail-closed)', {
				key,
				error: errorMessage,
			});
			return { allowed: false, current: options.max };
		}
		logger.warn('Rate limiter Redis unavailable (peek), failing open', {
			key,
			error: errorMessage,
		});
		return { allowed: true, current: 0 };
	}
}

/**
 * Increments a rate-limit counter by 1 (creating it with the given TTL on
 * first write). Used by the increment-on-failure pattern alongside
 * `peekRateLimit`. No allow/deny decision is returned — call `peekRateLimit`
 * before the protected operation to gate, and call this only after an
 * observed failure.
 *
 * Errors are swallowed (logged) — counting is best-effort and must not
 * block the hot path.
 */
export async function recordRateLimitHit(key: string, windowSec: number): Promise<void> {
	try {
		const redis = getRedis();
		const count = await redis.incr(`rl:${key}`);
		if (count === 1) {
			await redis.expire(`rl:${key}`, windowSec);
		}
	} catch (err) {
		logger.warn('Rate limiter Redis unavailable (record), counter not incremented', {
			key,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}
