/**
 * Shared in-memory throttle for `last_used_at` updates across auth token types
 * (API keys + OAuth access tokens). Closes F-01-015 — see the original rationale
 * in services/api-keys.ts: a polling MCP client would otherwise write
 * `last_used_at` on every request (~120 writes/h/token), a pure WAL hot-spot for
 * a column nobody reads sub-minute. We cap it to one write per token per window.
 *
 * The cache is process-local (each instance throttles independently — desired,
 * no cross-instance coordination) and keyed by a caller-namespaced id, so the
 * API-key and OAuth keyspaces never collide.
 */
const LAST_USED_THROTTLE_MS = 60_000;
const cache = new Map<string, number>();

/**
 * Returns true at most once per `LAST_USED_THROTTLE_MS` per `key`. Callers
 * should namespace the key (e.g. `apikey:<id>` / `oauth:<id>`).
 */
export function shouldRecordLastUsed(key: string, now: number = Date.now()): boolean {
	const last = cache.get(key);
	if (last !== undefined && now - last < LAST_USED_THROTTLE_MS) return false;
	cache.set(key, now);
	return true;
}

/** Exposed for tests only — never call from production code. */
export function __resetLastUsedThrottleForTests(): void {
	cache.clear();
}
