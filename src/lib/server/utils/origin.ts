import { config, isDev } from '../config';

/**
 * Same-origin allowlist for WebSocket upgrade and other defense-in-depth
 * checks where we cannot rely on the browser's CORS/SameSite enforcement
 * (WebSocket upgrades bypass CORS entirely, and SameSite cookies do not
 * gate the WS handshake — see F-07-002 / CSWSH).
 *
 * Sources, in priority order:
 *   1. `config.appUrl` (always — this is our own canonical front-end)
 *   2. `EXTRA_ALLOWED_ORIGINS` (CSV) — for staging hosts, custom domains,
 *      reverse-proxy fronts. Each value must be a fully-qualified origin
 *      (`scheme://host[:port]`, no path, no trailing slash).
 *   3. Dev convenience (only when `NODE_ENV !== 'production'`):
 *      Any `http://localhost:<port>` or `http://127.0.0.1:<port>` is
 *      accepted. Vite picks the next free port if 5173 is in use
 *      (5174, 5175, …) and pinning a single port would silently
 *      break the WebSocket upgrade for everyone whose machine has
 *      the default port taken. The `isDev` gate keeps this lax check
 *      out of production where the allowlist is strict-equality only.
 *
 * Origins are normalised via `URL().origin` (lowercased host, default
 * ports stripped, no path) before being added to the set, so the
 * comparison in `isAllowedOrigin()` is a strict equality check.
 */
function normaliseOrigin(value: string): string | null {
	try {
		return new URL(value).origin;
	} catch {
		return null;
	}
}

let cachedAllowedOrigins: ReadonlySet<string> | null = null;

/**
 * Returns the cached set of allowed origins. Cache is module-scoped, which
 * matches the `config` object's read-once-at-startup contract — env changes
 * during a process lifetime are not picked up (intentional; production env
 * is immutable, dev hot-reloads the module on change).
 */
export function getAllowedOrigins(): ReadonlySet<string> {
	if (cachedAllowedOrigins) return cachedAllowedOrigins;

	const set = new Set<string>();

	const appOrigin = normaliseOrigin(config.appUrl);
	if (appOrigin) set.add(appOrigin);

	for (const raw of config.extraAllowedOrigins) {
		const origin = normaliseOrigin(raw);
		if (origin) set.add(origin);
	}

	cachedAllowedOrigins = set;
	return set;
}

/**
 * Dev-only escape hatch: allow any `http://localhost:<port>` and
 * `http://127.0.0.1:<port>`. Vite picks the next free port when 5173 is
 * taken; hard-coding a single port forces every developer with a busy
 * 5173 to set `EXTRA_ALLOWED_ORIGINS` manually. Gated on `isDev` so
 * production keeps strict equality only.
 */
function isDevLocalhostOrigin(normalised: string): boolean {
	if (!isDev) return false;
	try {
		const u = new URL(normalised);
		if (u.protocol !== 'http:') return false;
		return u.hostname === 'localhost' || u.hostname === '127.0.0.1';
	} catch {
		return false;
	}
}

/**
 * Strict equality check against the allowlist.
 *
 * Returns `false` for missing / empty / null origins. Browsers MUST send
 * an `Origin` header on WebSocket upgrade handshakes (RFC 6455 § 4.1) and
 * on cross-origin fetches; the only callers without an Origin header are
 * non-browser clients (curl, wscat, server-to-server tools) — those must
 * use API-key auth instead of cookie auth, so rejecting them here is
 * correct defense.
 *
 * The check is case-insensitive on the scheme + host portion (URL
 * normalisation handles this) and exact on the port.
 */
export function isAllowedOrigin(origin: string | null | undefined): boolean {
	if (!origin) return false;
	const normalised = normaliseOrigin(origin);
	if (!normalised) return false;
	if (getAllowedOrigins().has(normalised)) return true;
	return isDevLocalhostOrigin(normalised);
}

/**
 * Test-only: clear the module cache so tests that mutate `config` (or rely
 * on a fresh state per case) get a recomputed allowlist on the next call.
 *
 * Not exported via the public app surface — meant for vitest spec files.
 */
export function __resetAllowedOriginsCacheForTests(): void {
	cachedAllowedOrigins = null;
}
