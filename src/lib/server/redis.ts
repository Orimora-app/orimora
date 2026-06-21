/**
 * Shared Redis client for server-side modules (rate-limiting, WebAuthn
 * challenge store, future caches).
 *
 * Lazily initialised so test suites that don't touch Redis don't open a
 * connection. Single client per process — `ioredis` multiplexes commands
 * over one TCP connection, which is exactly what we want for our access
 * patterns (small, frequent commands, no pub/sub conflicts).
 *
 * Configuration is intentionally conservative:
 * - `enableOfflineQueue: false` — fail fast if Redis is down rather than
 *   queueing commands that would only land late or out-of-order. Callers
 *   decide their own fail-open / fail-closed policy. (Exception: the vitest
 *   runner uses `true` so the first command per worker waits for the handshake
 *   instead of flaking with "Stream isn't writeable" — TA-08.)
 * - `maxRetriesPerRequest: 2` — bounded retry budget to avoid pile-up
 *   during prolonged outages.
 * - `retryStrategy` — exponential-ish backoff capped at 5s.
 * - `keepAlive: 30s` — TCP keepalive so an idle connection is not silently
 *   dropped by the network/proxy; without it the next command after an idle
 *   gap throws "Stream isn't writeable" (enableOfflineQueue:false).
 *
 * Because `enableOfflineQueue:false` makes the FIRST command after a (re)start
 * throw until the socket is `ready`, `warmRedis()` is called once at boot to
 * establish + verify the connection before traffic arrives — otherwise the
 * fail-closed rate limiters (login, magic-link, OAuth token/register, passkey)
 * 503 for the first requests after every deploy. See `bootstrapServerOnce`.
 *
 * The shared `error` listener keeps Node from crashing on transient
 * connection errors; individual callers log their own failures with
 * domain context.
 */

import Redis from 'ioredis';
import { config } from './config';
import { logger } from './logger';

let _redis: Redis | null = null;

export function getRedis(): Redis {
	if (!_redis) {
		_redis = new Redis(config.redisUrl, {
			// Production/dev fail fast (callers own their fail-open/closed policy).
			// TA-08: under the vitest runner the lazy connection races the first
			// command — each worker's FIRST redis command throws "Stream isn't
			// writeable" before the socket is `ready` (warmRedis runs only in
			// hooks.server.ts, not the test setup). Nothing waits on fail-fast in
			// tests, so let the first command queue until the handshake completes
			// instead of flaking. Production stays fail-fast.
			enableOfflineQueue: config.nodeEnv === 'test',
			maxRetriesPerRequest: 2,
			retryStrategy: (times) => Math.min(times * 500, 5000),
			reconnectOnError: () => true,
			// 30s TCP keepalive — prevents the network/proxy from silently
			// dropping an idle connection (which would make the next command
			// throw "Stream isn't writeable" under enableOfflineQueue:false).
			keepAlive: 30_000,
			connectTimeout: 10_000,
		});

		// L-12: keep the listener (prevents an unhandled 'error' from crashing the
		// process) but no longer swallow silently — log at debug so a hard outage
		// (auth/DNS/cert) is diagnosable without flooding logs during reconnect
		// storms. Callers still log their own domain-specific failures.
		_redis.on('error', (err) => logger.debug('Redis client error', { error: err }));
	}
	return _redis;
}

/**
 * Establishes + verifies the shared Redis connection once at boot, before the
 * server accepts traffic. Without this, `enableOfflineQueue:false` makes the
 * first commands after every (re)start throw until the socket is `ready` — which
 * 503s the fail-closed rate limiters (login, magic-link, OAuth token/register,
 * passkey) for the first requests after each deploy. Best-effort: retries a PING
 * for a few seconds, then gives up (the client keeps reconnecting on its own).
 */
export async function warmRedis(): Promise<void> {
	const redis = getRedis();
	const deadline = 5_000;
	const step = 200;
	for (let waited = 0; waited <= deadline; waited += step) {
		try {
			await redis.ping();
			logger.info('Redis connection warmed', { status: redis.status });
			return;
		} catch {
			await new Promise((r) => setTimeout(r, step));
		}
	}
	logger.warn('Redis warm-up did not complete within budget — connecting lazily', {
		status: redis.status,
	});
}

/**
 * Test-only helper: replaces the lazily-cached client. Used to inject a
 * fresh client between test suites or to swap in a mock. Not exported
 * from any public barrel — production code should never call this.
 */
export function __setRedisForTests(client: Redis | null): void {
	_redis = client;
}
