/**
 * Redis-backed one-time storage for WebAuthn challenges.
 *
 * ## Why Redis instead of an in-memory Map
 *
 * The previous implementation kept challenges in a module-level `Map`,
 * which has two failure modes that block production scaling:
 *
 *  1. **Multi-instance breakage.** If `setChallenge` and `consumeChallenge`
 *     land on different Node processes (Coolify scale-out, Docker-Compose
 *     replicas, blue/green rolling deploy), Passkey login fails with a
 *     "challenge expired" error — the second process simply never saw the
 *     challenge. Symptoms appear non-deterministic, hard to diagnose.
 *  2. **Bounded-but-leaky cleanup.** The old store only triggered cleanup
 *     when `size > 100`. A small user base never reaches that threshold,
 *     so expired entries accumulate forever (slow leak, finding F-01-014).
 *
 * Both go away with Redis: the store is process-shared, and Redis evicts
 * keys via its native TTL (no application-level cleanup needed).
 *
 * ## Fail-closed policy
 *
 * Unlike rate-limiting (where Redis-down → fail-open is acceptable
 * because the worst case is "no throttling for a few seconds"), the
 * WebAuthn challenge store MUST fail closed. If `consumeChallenge`
 * cannot atomically retrieve+delete a one-time value, treating that as
 * "no challenge stored" lets an attacker either:
 *
 *  - replay a previously captured challenge (if Redis is partitioned and
 *    the entry survives), or
 *  - bypass challenge verification entirely (if the route falls back to
 *    "no challenge" → "skip verification").
 *
 * Therefore both helpers throw `WebAuthnStoreUnavailable` when Redis is
 * unreachable. Callers wrap that in a 500/503 response — they never
 * silently proceed with no challenge.
 *
 * ## Atomicity
 *
 * `consumeChallenge` uses `GETDEL` (Redis 6.2+), which is a single
 * atomic operation. Two concurrent verify requests for the same key get
 * exactly one non-null result; the second receives `null`. This is the
 * same shape as the magic-link race fix (F-01-009): atomicity at the
 * storage layer, not at the application layer.
 *
 * ## TTL
 *
 * 5 minutes matches the previous implementation. That window covers
 * normal Passkey UX (browser prompt → user attention → biometric
 * gesture) with comfortable headroom; longer increases the replay
 * window unnecessarily.
 */

import { getRedis } from '#lib/server/redis.ts';
import { logger } from '#lib/server/logger.ts';
import { InfrastructureError } from '#lib/server/errors.ts';

const CHALLENGE_TTL_SECONDS = 5 * 60;
const KEY_PREFIX = 'webauthn:';

/**
 * Thrown when the underlying store is not available. Callers MUST
 * surface this as a server error and refuse the WebAuthn flow — never
 * fall back to "treat as missing challenge".
 */
export class WebAuthnStoreUnavailable extends InfrastructureError {
	constructor(cause: unknown) {
		super('redis', { cause, message: 'WebAuthn challenge store is unavailable' });
	}
}

function fullKey(key: string): string {
	return `${KEY_PREFIX}${key}`;
}

/**
 * Stores a WebAuthn challenge. Auto-expires after 5 minutes via Redis
 * native TTL — no application cleanup necessary.
 *
 * Throws {@link WebAuthnStoreUnavailable} if Redis is unreachable. The
 * caller MUST treat this as a hard failure (no fallback to in-memory).
 */
export async function setChallenge(key: string, challenge: string): Promise<void> {
	try {
		const redis = getRedis();
		await redis.set(fullKey(key), challenge, 'EX', CHALLENGE_TTL_SECONDS);
	} catch (err) {
		logger.error('WebAuthn challenge store: SET failed', {
			key,
			error: err instanceof Error ? err.message : String(err),
		});
		throw new WebAuthnStoreUnavailable(err);
	}
}

/**
 * Atomically retrieves and deletes a stored challenge (one-time use).
 * Uses Redis `GETDEL` (Redis 6.2+) so two concurrent consume requests
 * cannot both succeed.
 *
 * Returns `null` when no entry exists (or it expired) — that is the
 * normal "wrong/old challenge" path and the caller renders a 4xx.
 *
 * Throws {@link WebAuthnStoreUnavailable} if Redis is unreachable; the
 * caller MUST surface this as a 5xx and never fall through.
 */
export async function consumeChallenge(key: string): Promise<string | null> {
	try {
		const redis = getRedis();
		const value = await redis.getdel(fullKey(key));
		return value;
	} catch (err) {
		logger.error('WebAuthn challenge store: GETDEL failed', {
			key,
			error: err instanceof Error ? err.message : String(err),
		});
		throw new WebAuthnStoreUnavailable(err);
	}
}
