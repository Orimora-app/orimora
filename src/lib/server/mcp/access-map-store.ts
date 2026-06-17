/**
 * Per-process AccessMap cache for MCP requests (F-08-007).
 *
 * Pre-fix `createMcpServer` instantiated a fresh in-memory cache on every
 * request. The TTL constant existed (`ACCESS_MAP_TTL_MS = 60_000`) but was
 * useless because the closure variable was thrown away after each request
 * — every MCP tool call paid the full `loadAccessMap` cost (2+ SQL queries
 * for restricted keys). At 30 tool calls/min from an active Claude-Desktop
 * or Cursor session that's 30 unnecessary permission reloads.
 *
 * This store moves the cache up one scope (module singleton) so multiple
 * requests for the same API key share one map until it ages out. Keys are
 * `${teamId}:${apiKeyId}` to keep the (admittedly impossible at the moment)
 * cross-team API-key-id collision case isolated. Cache entries store the
 * full `AccessMap` plus `expiresAt`; reads past TTL trigger a single
 * synchronous reload via the supplied loader and replace the entry.
 *
 * Invalidation strategy (A3-L-12):
 *   - The scope-mutation routes (apiKeys.setCollectionScopes /
 *     setDocumentOverride / removeDocumentOverride) call `clearMcpAccessMap`
 *     right after the write, so a permission change takes effect IMMEDIATELY for
 *     that key instead of lingering up to the TTL. This is the precise, low-
 *     coupling invalidation hook (routes already hold teamId + keyId).
 *   - The 60-second TTL remains the backstop for anything not explicitly busted.
 *   - Revoked keys never reach the cache — `validateApiKey` rejects them first.
 *   - `clearMcpAccessMap` / `clearAllMcpAccessMaps` also give tests a
 *     deterministic reset.
 */

import type { AccessMap } from '../services/api-key-access';

const TTL_MS = 60_000;

interface Entry {
	accessMap: AccessMap;
	expiresAt: number;
}

const store = new Map<string, Entry>();

function cacheKey(teamId: string, apiKeyId: string): string {
	return `${teamId}:${apiKeyId}`;
}

/**
 * Returns the cached AccessMap if fresh, otherwise calls the loader,
 * stores the result, and returns it. Loader exceptions propagate (caller
 * should wrap with its own error handling — we don't want to cache or
 * mask DB failures).
 */
export async function getCachedAccessMap(
	teamId: string,
	apiKeyId: string,
	loader: () => Promise<AccessMap>
): Promise<AccessMap> {
	const key = cacheKey(teamId, apiKeyId);
	const now = Date.now();
	const hit = store.get(key);
	if (hit && hit.expiresAt > now) {
		return hit.accessMap;
	}
	const accessMap = await loader();
	store.set(key, { accessMap, expiresAt: now + TTL_MS });
	return accessMap;
}

/**
 * Forcibly drops the cached entry for a single API key. Optional helper
 * for `apiKeys.revoke` paths that want sub-TTL invalidation guarantees.
 */
export function clearMcpAccessMap(teamId: string, apiKeyId: string): void {
	store.delete(cacheKey(teamId, apiKeyId));
}

/** Used in tests to reset between cases. */
export function clearAllMcpAccessMaps(): void {
	store.clear();
}

/** Diagnostic helper for tests/operators. Not used in production code paths. */
export function mcpAccessMapCacheSize(): number {
	return store.size;
}
