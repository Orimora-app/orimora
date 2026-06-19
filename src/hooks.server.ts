import type { Handle, HandleServerError } from '@sveltejs/kit';
import { redirect, json } from '@sveltejs/kit';
import { teams } from '$lib/server/db/schema';
import { isMfaGateBlocking } from '$lib/server/services/mfa-enforcement';
import { randomUUID } from 'node:crypto';
import { sequence } from '@sveltejs/kit/hooks';
import { building } from '$app/environment';
import { env } from '$env/dynamic/private';
import { paraglideMiddleware } from '$lib/paraglide/server.js';
import { getDb } from '$lib/server/db';
import { validateSession, SESSION_COOKIE } from '$lib/server/auth/session';
import { validateApiKey } from '$lib/server/services/api-keys';
import { validateScimToken } from '$lib/server/services/scim-tokens';
import { checkRateLimit, peekRateLimit, recordRateLimitHit } from '$lib/server/rate-limit';
import { startWorkers, stopWorkers } from '$lib/server/queues';
import { warmRedis } from '$lib/server/redis';
import { closeTransporter } from '$lib/server/email';
import { bus } from '$lib/server/event-bus';
import { webhookSubscriber } from '$lib/server/subscribers/webhook.subscriber';
import { pushAutoSendSubscriber } from '$lib/server/subscribers/push-auto-send.subscriber';
import { gitMirrorFolderSubscriber } from '$lib/server/subscribers/git-mirror-folder.subscriber';
import { handleCollabUpgrade } from '$lib/server/collaboration/hocuspocus';
import { logger } from '$lib/server/logger';
import { pseudonymiseIpForLogs } from '$lib/server/auth/log-pii';
import { isProd, config, isMcpOAuthEnabled } from '$lib/server/config';
import {
	protectedResourceMetadata,
	authorizationServerMetadata,
} from '$lib/server/auth/oauth/discovery';
import { seedBadges, awardPoints } from '$lib/server/gamification/service';
import { bootstrapSystemGroups } from '$lib/server/setup/bootstrapSystemGroups';
import { users } from '$lib/server/db/schema';
import { and, eq } from 'drizzle-orm';
import { LOCALE_COOKIE_NAME, LOCALE_COOKIE_OPTIONS } from '$lib/i18n-config';
import { runWithRequestContext, getCorrelationId } from '$lib/server/observability/request-context';
import { getErrorTracker } from '$lib/server/observability/error-tracker';
import {
	httpRequestsTotal,
	httpRequestDuration,
	recordRateLimitBlock,
} from '$lib/server/observability/metrics';
import type { Capability } from '$lib/server/policies/capabilities';

// Register EventBus subscribers (idempotent — safe under Vite HMR re-evaluation)
bus.registerSubscriber('webhook', webhookSubscriber);
// "Senden an" (Mechanik B) auto-on-publish: pushes a document to its opted-in
// endpoints on every document.published event.
bus.registerSubscriber('push-auto-send', pushAutoSendSubscriber);
// Git-mirror folder connections: push a collection's published docs to a repo
// whenever a document in it is published.
bus.registerSubscriber('git-mirror-folder', gitMirrorFolderSubscriber);
// The curated publishing-channel model (event-driven auto-push of every
// document change to scope-mapped channels) was fully removed. Outbound
// delivery now flows through neutral surviving primitives only: folder
// git-mirror connections (above) and the explicit "Senden an" push endpoints
// (push-auto-send, above) — see internal/löschbar/design-curated-teardown.md.

/**
 * F-01-019: process-bootstrap side-effects (BullMQ workers + one-time DB seeds)
 * that must run EXACTLY ONCE. A module-local flag is reset whenever Vite
 * re-evaluates this module under HMR — which would spawn a second set of workers
 * and re-run the seeds — so the guard lives on `globalThis` and survives
 * re-evaluation. Skipped entirely under test so importing the hooks module never
 * starts workers or touches the database (no Vitest leakage).
 */
const BOOTSTRAPPED = Symbol.for('orimora.server.bootstrapped');
function bootstrapServerOnce(): void {
	const g = globalThis as typeof globalThis & { [BOOTSTRAPPED]?: boolean };
	// `building` is true during `vite build`/prerender, where this module is
	// imported but the DB/Redis hosts are NOT reachable (Coolify UUID hostnames
	// only resolve on the runtime network). Opening connections here — workers,
	// DB seeds, or the Redis warm-up — fails with ENOTFOUND and aborts the build.
	// Bootstrap is a runtime-only concern, so skip it entirely while building.
	if (building || g[BOOTSTRAPPED] || config.nodeEnv === 'test') return;
	g[BOOTSTRAPPED] = true;

	// Establish the shared Redis connection before traffic arrives so the
	// fail-closed rate limiters (login, magic-link, OAuth token/register,
	// passkey) don't 503 on the first requests after a (re)start. Best-effort.
	void warmRedis();

	startWorkers();

	bootstrapSystemGroups(getDb()).catch((err) =>
		logger.error('System groups bootstrap failed', { error: err })
	);

	seedBadges(getDb()).catch((err) => logger.error('Badge seeding failed', { error: err }));
}
bootstrapServerOnce();

const DEFAULT_DOCS_ORIGIN = 'https://docs.orimora.com';

/**
 * Starlight docs are deployed on a separate host (see docs/guides/coolify).
 * Links to /docs on the app domain redirect so bookmarks and old marketing URLs still work.
 */
const docsPathRedirectHandle: Handle = async ({ event, resolve }) => {
	const { pathname } = event.url;
	if (pathname !== '/docs' && !pathname.startsWith('/docs/')) {
		return resolve(event);
	}
	const method = event.request.method;
	if (method !== 'GET' && method !== 'HEAD') {
		return resolve(event);
	}
	const base = (env.DOCS_URL ?? DEFAULT_DOCS_ORIGIN).replace(/\/$/, '');
	const rel = pathname.replace(/^\/docs\/?/, '');
	const target = rel ? `${base}/${rel}` : base;
	return Response.redirect(`${target}${event.url.search}`, 302);
};

/**
 * OAuth discovery for MCP clients (RFC 9728 + RFC 8414).
 *
 * When `MCP_OAUTH_ENABLED` (default), this serves the protected-resource and
 * authorization-server metadata so Claude mobile / claude.ai Custom Connectors
 * can discover and run the OAuth flow against `/api/mcp`. The metadata is
 * served straight from the hook (not a SvelteKit route) because the framework
 * router ignores leading-dot directories like `.well-known`. The docs are
 * public + unauthenticated, so CORS is `*` and they cache for 5 min.
 *
 * When OAuth is disabled (F-13-002 legacy behaviour) the server presents as
 * Bearer-only: these probes 404. The 404 uses `no-store` (not the old 24h
 * cache) so flipping `MCP_OAUTH_ENABLED=true` is discovered immediately rather
 * than after a stale cache window.
 */
const WELL_KNOWN_PROTECTED_RESOURCE = '/.well-known/oauth-protected-resource';
const WELL_KNOWN_AUTH_SERVER = '/.well-known/oauth-authorization-server';

const wellKnownOAuthHandle: Handle = async ({ event, resolve }) => {
	const { pathname } = event.url;
	const isProtectedResource =
		pathname === WELL_KNOWN_PROTECTED_RESOURCE ||
		pathname.startsWith(`${WELL_KNOWN_PROTECTED_RESOURCE}/`);
	const isAuthServer =
		pathname === WELL_KNOWN_AUTH_SERVER || pathname.startsWith(`${WELL_KNOWN_AUTH_SERVER}/`);
	if (!isProtectedResource && !isAuthServer) {
		return resolve(event);
	}

	// Disabled → Bearer-only. no-store so a later enable is picked up at once.
	if (!isMcpOAuthEnabled()) {
		return new Response('Not Found — this MCP server uses Bearer API keys, not OAuth.\n', {
			status: 404,
			headers: {
				'Content-Type': 'text/plain; charset=utf-8',
				'Cache-Control': 'no-store',
			},
		});
	}

	// Public discovery docs — wildcard CORS, no credentials.
	const corsHeaders: Record<string, string> = { 'Access-Control-Allow-Origin': '*' };
	if (event.request.method === 'OPTIONS') {
		return new Response(null, {
			status: 204,
			headers: {
				...corsHeaders,
				'Access-Control-Allow-Methods': 'GET, OPTIONS',
				'Access-Control-Allow-Headers': '*',
				'Access-Control-Max-Age': '600',
			},
		});
	}

	const body = isProtectedResource ? protectedResourceMetadata() : authorizationServerMetadata();
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'public, max-age=300',
			...corsHeaders,
		},
	});
};

const i18nHandle: Handle = async ({ event, resolve }) => {
	return paraglideMiddleware(event.request, ({ request, locale }) => {
		event.locals.locale = locale;
		return resolve(
			{ ...event, request },
			{
				transformPageChunk: ({ html }) => html.replace('lang="en"', `lang="${locale}"`),
			}
		);
	});
};

// Expose collab upgrade handler for the custom production server entry.
// In dev mode the Vite plugin handles this via ssrLoadModule instead.
(globalThis as Record<string, unknown>).__handleCollabUpgrade = handleCollabUpgrade;

// F-22-001: Expose graceful-shutdown helpers to server.js. The
// production entry-point lives outside the SvelteKit-bundled module
// graph, so it cannot import these directly — the globalThis bridge
// is the same pattern we already use for __handleCollabUpgrade. dev
// mode never invokes server.js so the SIGTERM-path is production-only.
(globalThis as Record<string, unknown>).__gracefulShutdown = async (): Promise<void> => {
	await stopWorkers();
	closeTransporter();
};

const API_RATE_LIMIT_MAX = 100;
const API_RATE_LIMIT_WINDOW_SEC = 60;

/**
 * Per-IP failure-only counter for the Bearer-token auth path (F-01-012).
 * After this many rejected API-key validations within the window, the
 * hook short-circuits subsequent attempts from that IP without doing the
 * DB lookup. A legitimate caller with a valid key is never throttled
 * because successful validations do NOT bump the counter.
 *
 * Window of 5 min × 10 fails ≈ 1 attempt every 30s before throttle —
 * harmless for any real-world misconfigured client (one retry burst on
 * deploy), brutal for any brute-force scanner.
 */
const API_KEY_FAIL_LIMIT = 10;
const API_KEY_FAIL_WINDOW_SEC = 300;

const dbHandle: Handle = async ({ event, resolve }) => {
	event.locals.db = getDb();
	// Pre-initialize capabilities to empty set; filled by authHandle when user is known.
	event.locals.capabilities = new Set<Capability>();
	return resolve(event);
};

/**
 * E4.3: bind a per-request correlation ID for the whole request lifetime so all
 * log lines, audit events and errors share it. Honours an inbound `X-Request-Id`
 * (trusted reverse proxies / clients) when it looks safe, else mints a UUID, and
 * echoes it back as `X-Request-Id` for client-side correlation.
 */
const correlationIdHandle: Handle = async ({ event, resolve }) => {
	const inbound = event.request.headers.get('x-request-id');
	const correlationId =
		inbound && /^[A-Za-z0-9._-]{8,128}$/.test(inbound) ? inbound : randomUUID();
	return runWithRequestContext({ correlationId }, async () => {
		const response = await resolve(event);
		response.headers.set('X-Request-Id', correlationId);
		return response;
	});
};

/**
 * E4.2: record HTTP golden-signal metrics (count + duration) per request.
 * `route` is the bounded SvelteKit route id, never the raw path/userId, to keep
 * label cardinality low.
 */
const metricsHandle: Handle = async ({ event, resolve }) => {
	const start = performance.now();
	const response = await resolve(event);
	const route = event.route.id ?? 'unmatched';
	const method = event.request.method;
	httpRequestsTotal.inc({ route, method, status: String(response.status) });
	httpRequestDuration.observe({ route, method }, (performance.now() - start) / 1000);
	return response;
};

const authHandle: Handle = async ({ event, resolve }) => {
	const sessionId = event.cookies.get(SESSION_COOKIE);

	if (sessionId) {
		try {
			const result = await validateSession(event.locals.db, sessionId);
			if (result) {
				event.locals.user = result.user;
				event.locals.session = result.session;

				// Mirror capabilities to locals so existing call sites
				// (`event.locals.capabilities.has(...)`) keep working.
				// validateSession already loaded them — no second roundtrip.
				event.locals.capabilities = result.user.capabilities;

				const storedLocale = result.user.locale;
				const cookieLocale = event.cookies.get(LOCALE_COOKIE_NAME);
				if (storedLocale && storedLocale !== cookieLocale) {
					event.cookies.set(LOCALE_COOKIE_NAME, storedLocale, LOCALE_COOKIE_OPTIONS);
				}

				// Fire daily_active on app navigations to drive the streak counter.
				// The 23h cooldown (1380 min) ensures it only awards once per day.
				// Fire-and-forget — no await, never blocks the response.
				const { pathname } = event.url;
				if (
					result.user.teamId &&
					!pathname.startsWith('/api/') &&
					!pathname.startsWith('/_app/')
				) {
					awardPoints(
						event.locals.db,
						result.user.id,
						result.user.teamId,
						'daily_active'
					).catch((err) => logger.warn('awardPoints failed', { error: String(err) }));
				}
			} else {
				event.cookies.delete(SESSION_COOKIE, { path: '/' });
			}
		} catch (err) {
			// H-1: validateSession returns null for an invalid token — reaching here
			// means an unexpected (most likely DB) failure. Escalate so a DB outage
			// is visible instead of silently logging every request out, while still
			// failing closed (clear the cookie).
			logger.error('Session validation error', { error: err });
			getErrorTracker().captureException(err, {
				level: 'error',
				transaction: 'auth.session.validate',
			});
			event.cookies.delete(SESSION_COOKIE, { path: '/' });
		}
		return resolve(event);
	}

	// Bearer token auth for API routes.
	//
	// Closes F-01-012 (P1) — API-Key Brute-Force defense:
	//   Pre-fix, every Bearer-prefixed Authorization header on an API
	//   route triggered an unconditional DB lookup via validateApiKey.
	//   An attacker could scan the `kb_*` keyspace at thousands of
	//   guesses per second, generating DB load and (more importantly)
	//   finding valid keys in finite time without any throttle.
	//
	//   Fix: per-IP failure-only counter via the new `peekRateLimit` /
	//   `recordRateLimitHit` helpers. Successful validations DO NOT
	//   increment the counter, so a legitimate caller with a working key
	//   is never throttled regardless of call rate. Each failure (null
	//   from validateApiKey, suspended user, DB error) bumps the IP's
	//   counter. After API_KEY_FAIL_LIMIT failures within the window we
	//   skip the DB lookup entirely and let the request proceed without
	//   `event.locals.user` set — the route layer's `requireUser` /
	//   `requireApiOrCapability` check then rejects in constant time,
	//   removing the DB-load amplification.
	//
	//   Failed attempts are logged with the first 8 chars of the token
	//   (informative without leaking the secret) so brute-force patterns
	//   are visible in operations dashboards. Successful validations
	//   are NOT logged here (would be one log line per API call).
	const authHeader = event.request.headers.get('authorization');
	const isApiKeyRoute =
		event.url.pathname.startsWith('/api/v1/') ||
		event.url.pathname === '/api/attachments.upload';

	if (authHeader?.startsWith('Bearer kb_') && isApiKeyRoute) {
		const clientIpRaw = event.getClientAddress();
		// A3-L-18: keep the raw IP only for the (non-logged) rate-limit key; the
		// non-redacting logger gets a pseudonymised, still-correlatable token.
		const clientIp = pseudonymiseIpForLogs(clientIpRaw);
		const failKey = `apikey-fail:ip:${clientIpRaw}`;

		// API-key brute-force gate: fail-closed on Redis-down (F-03-012).
		// A fail-open path here would let an attacker enumerate API keys at
		// line speed during any Redis outage. We treat the unavailable
		// throttle as "throttle-engaged" → skip the DB lookup, bounce the
		// request (no apiKey on locals → 401 from the route).
		const peek = await peekRateLimit(failKey, {
			max: API_KEY_FAIL_LIMIT,
			failClosed: true,
		});
		if (!peek.allowed) {
			logger.warn('API key brute-force throttle hit — skipping DB lookup', {
				clientIp,
				failures: peek.current,
			});
			return resolve(event);
		}

		const raw = authHeader.slice('Bearer '.length);
		try {
			const validated = await validateApiKey(event.locals.db, raw);
			if (validated) {
				const [user] = await event.locals.db
					.select()
					.from(users)
					.where(and(eq(users.id, validated.userId), eq(users.teamId, validated.teamId)))
					.limit(1);
				if (user && !user.suspendedAt) {
					// API-key auth intentionally does NOT preload capabilities
					// (see /api/v1/me comment + ADR 0004). Routes that need
					// them call requireApiOrCapability which loads on demand.
					// The empty Set keeps the SessionUser shape satisfied.
					event.locals.user = { ...user, capabilities: new Set<Capability>() };
					event.locals.apiKey = validated;
				} else if (user?.suspendedAt) {
					await recordRateLimitHit(failKey, API_KEY_FAIL_WINDOW_SEC);
					logger.warn('API key used by suspended user', { userId: user.id, clientIp });
				} else {
					await recordRateLimitHit(failKey, API_KEY_FAIL_WINDOW_SEC);
					logger.warn('API key references missing user (orphaned key)', {
						userId: validated.userId,
						clientIp,
					});
				}
			} else {
				await recordRateLimitHit(failKey, API_KEY_FAIL_WINDOW_SEC);
				logger.warn('API key validation failed', {
					clientIp,
					tokenPrefix: raw.slice(0, 8),
				});
			}
		} catch (err) {
			// H-1: an invalid key returns null; reaching here is an unexpected (most
			// likely DB) failure → escalate, but still fail closed (record the hit).
			await recordRateLimitHit(failKey, API_KEY_FAIL_WINDOW_SEC);
			logger.error('API key validation error', { clientIp, error: err });
			getErrorTracker().captureException(err, {
				level: 'error',
				transaction: 'auth.apiKey.validate',
			});
		}
	}

	// SCIM provisioning bearer token (E2.3) — `Bearer scim_…` on `/scim/v2/*`.
	// Same fail-closed brute-force throttle as API keys; on success the token's
	// team is exposed via `locals.scimToken` and every SCIM query scopes to it.
	if (authHeader?.startsWith('Bearer scim_') && event.url.pathname.startsWith('/scim/v2')) {
		const clientIpRaw = event.getClientAddress();
		// A3-L-18: raw IP only for the rate-limit key; pseudonymise for the logger.
		const clientIp = pseudonymiseIpForLogs(clientIpRaw);
		const failKey = `scim-fail:ip:${clientIpRaw}`;
		const peek = await peekRateLimit(failKey, { max: API_KEY_FAIL_LIMIT, failClosed: true });
		if (!peek.allowed) {
			logger.warn('SCIM token brute-force throttle hit — skipping DB lookup', {
				clientIp,
				failures: peek.current,
			});
			return resolve(event);
		}
		const raw = authHeader.slice('Bearer '.length);
		try {
			const validated = await validateScimToken(event.locals.db, raw);
			if (validated) {
				event.locals.scimToken = validated;
			} else {
				await recordRateLimitHit(failKey, API_KEY_FAIL_WINDOW_SEC);
				logger.warn('SCIM token validation failed', {
					clientIp,
					tokenPrefix: raw.slice(0, 9),
				});
			}
		} catch (err) {
			// H-1: as above — escalate the unexpected (DB) failure, fail closed.
			await recordRateLimitHit(failKey, API_KEY_FAIL_WINDOW_SEC);
			logger.error('SCIM token validation error', { clientIp, error: err });
			getErrorTracker().captureException(err, {
				level: 'error',
				transaction: 'auth.scimToken.validate',
			});
		}
	}

	return resolve(event);
};

/**
 * Global rate limiter for /api/ routes.
 * Keyed by userId (authenticated) or client IP (anonymous).
 * Auth-specific rate limits (login, OAuth) are applied separately in those routes.
 *
 * CSRF strategy: SameSite=lax on session cookies prevents cross-origin mutations.
 * Explicit CSRF tokens are not used; this is the industry-standard SPA approach and
 * sufficient given that all mutations require authenticated sessions with SameSite=lax.
 */
const rateLimitHandle: Handle = async ({ event, resolve }) => {
	const { pathname } = event.url;
	if (!pathname.startsWith('/api/')) return resolve(event);

	// Skip rate limiting for health checks
	if (pathname === '/api/health') return resolve(event);

	const userId = event.locals.user?.id;
	const clientIp = event.getClientAddress();
	// L-3: isolate each API key in its own bucket so one noisy/compromised key
	// neither throttles the owner's interactive session nor hides behind it.
	const apiKey = event.locals.apiKey;
	const key = apiKey ? `api:key:${apiKey.id}` : `api:${userId ?? clientIp}`;

	const { allowed, remaining } = await checkRateLimit(key, {
		max: API_RATE_LIMIT_MAX,
		window: API_RATE_LIMIT_WINDOW_SEC,
	});

	if (!allowed) {
		recordRateLimitBlock('api');
		return new Response(
			JSON.stringify({
				error: 'Too many requests',
				retryAfterSeconds: API_RATE_LIMIT_WINDOW_SEC,
			}),
			{
				status: 429,
				headers: {
					'Content-Type': 'application/json',
					'Retry-After': String(API_RATE_LIMIT_WINDOW_SEC),
					'X-RateLimit-Limit': String(API_RATE_LIMIT_MAX),
					'X-RateLimit-Remaining': '0',
				},
			}
		);
	}

	const response = await resolve(event);
	response.headers.set('X-RateLimit-Limit', String(API_RATE_LIMIT_MAX));
	response.headers.set('X-RateLimit-Remaining', String(remaining));
	return response;
};

/**
 * L-7: resolves the `Access-Control-Allow-Origin` value for a `/api/v1/*`
 * response. When no allowlist is configured, returns `'*'` (legacy behaviour —
 * safe for a bearer-auth, credential-less API). When an allowlist IS configured,
 * reflects the request `Origin` only if it matches, else `null` (omit the header
 * so the browser blocks the cross-origin read).
 */
function resolveApiCorsOrigin(requestOrigin: string | null): string | null {
	const allowlist = config.apiCorsAllowedOrigins;
	if (allowlist.length === 0) return '*';
	if (requestOrigin && allowlist.includes(requestOrigin)) return requestOrigin;
	return null;
}

/**
 * CORS origin for the MCP + OAuth browser surface (`/api/mcp`, `/oauth/*`).
 * Unlike the public v1 API this is NOT wildcard: it reflects only origins on
 * `config.oauth.corsOrigins` (default claude.ai). Credentials are never allowed
 * — tokens travel in the Authorization header, not cookies — so there is no
 * CSRF exposure from reflecting a script origin here.
 */
function resolveMcpOAuthCorsOrigin(requestOrigin: string | null): string | null {
	if (requestOrigin && config.oauth.corsOrigins.includes(requestOrigin)) return requestOrigin;
	return null;
}

/** True for the OAuth + MCP paths that accept cross-origin browser calls. */
function isMcpOAuthCorsPath(pathname: string): boolean {
	return pathname === '/api/mcp' || pathname.startsWith('/oauth/');
}

/**
 * Append an origin to the `form-action` directive of a CSP header string,
 * preserving every other directive. If the directive is absent it is added
 * (defaulting to `'self'` + origin). Idempotent — re-adding a present origin
 * is a no-op.
 */
function addFormActionOrigin(csp: string, origin: string): string {
	const directives = csp
		.split(';')
		.map((d) => d.trim())
		.filter(Boolean);
	let found = false;
	const next = directives.map((d) => {
		if (d !== 'form-action' && !d.startsWith('form-action ')) return d;
		found = true;
		return d.split(/\s+/).includes(origin) ? d : `${d} ${origin}`;
	});
	if (!found) next.push(`form-action 'self' ${origin}`);
	return next.join('; ');
}

const securityHandle: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	const { pathname } = event.url;

	// Standard security headers on every response.
	// NOTE: Content-Security-Policy is intentionally NOT set here — it is managed
	// by SvelteKit's built-in CSP with nonce support (svelte.config.js → kit.csp).
	// Setting it here would override the nonce injected into inline <script> tags
	// and break hydration.
	response.headers.set('X-Frame-Options', 'DENY');
	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

	// HSTS: only enable in production. Setting it on http://localhost would tell
	// the browser to never use http for that host again — breaks dev. Two years +
	// includeSubDomains is the modern baseline; add `; preload` only after the
	// domain is submitted to https://hstspreload.org (irreversible).
	if (isProd) {
		response.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
	}

	// OAuth consent must redirect the browser to the external redirect_uri after
	// approve/deny. The app-wide `form-action 'self'` (svelte.config.js) blocks
	// that redirect of the form-submission chain. Widen form-action — ONLY on the
	// consent page, ONLY to the origin of the *validated* redirect_uri that the
	// load function stashed on locals. SSR pages deliver CSP as a response header
	// (not a <meta> tag), so augmenting it here is authoritative.
	if (pathname === '/oauth/authorize' && event.locals.oauthFormActionOrigin) {
		const csp = response.headers.get('content-security-policy');
		if (csp) {
			response.headers.set(
				'content-security-policy',
				addFormActionOrigin(csp, event.locals.oauthFormActionOrigin)
			);
		}
	}

	// CORS: only allow cross-origin access on /api/v1/* routes (public API with key auth).
	// All other routes are same-origin only (no CORS headers = browser blocks cross-origin).
	if (pathname.startsWith('/api/v1/')) {
		const allowOrigin = resolveApiCorsOrigin(event.request.headers.get('origin'));
		if (allowOrigin) {
			response.headers.set('Access-Control-Allow-Origin', allowOrigin);
			response.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
			response.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
		}
		// Always vary on Origin so caches never serve one origin's CORS decision
		// to another.
		response.headers.set('Vary', 'Origin');
	} else if (isMcpOAuthCorsPath(pathname)) {
		const allowOrigin = resolveMcpOAuthCorsOrigin(event.request.headers.get('origin'));
		if (allowOrigin) {
			response.headers.set('Access-Control-Allow-Origin', allowOrigin);
			response.headers.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
			response.headers.set(
				'Access-Control-Allow-Headers',
				'Authorization, Content-Type, MCP-Protocol-Version'
			);
		}
		response.headers.set('Vary', 'Origin');
	}

	return response;
};

/** Handle pre-flight OPTIONS requests for /api/v1/ CORS. */
const corsPreflightHandle: Handle = async ({ event, resolve }) => {
	if (event.request.method !== 'OPTIONS') return resolve(event);
	const { pathname } = event.url;

	if (pathname.startsWith('/api/v1/')) {
		const allowOrigin = resolveApiCorsOrigin(event.request.headers.get('origin'));
		const headers: Record<string, string> = { Vary: 'Origin' };
		if (allowOrigin) {
			headers['Access-Control-Allow-Origin'] = allowOrigin;
			headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
			headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
			headers['Access-Control-Max-Age'] = '86400';
		}
		return new Response(null, { status: 204, headers });
	}

	if (isMcpOAuthCorsPath(pathname)) {
		const allowOrigin = resolveMcpOAuthCorsOrigin(event.request.headers.get('origin'));
		const headers: Record<string, string> = { Vary: 'Origin' };
		if (allowOrigin) {
			headers['Access-Control-Allow-Origin'] = allowOrigin;
			headers['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
			headers['Access-Control-Allow-Headers'] =
				'Authorization, Content-Type, MCP-Protocol-Version';
			headers['Access-Control-Max-Age'] = '600';
		}
		return new Response(null, { status: 204, headers });
	}

	return resolve(event);
};

/**
 * Team-enforced MFA (E2.5) — request-level hard gate. Runs after authHandle so
 * it sees the cookie session. F1 (audit 2026-06-01): a layout-`load`-only gate
 * was bypassable via `/api/*` and form actions (parent loads don't run before a
 * child action), so the gate lives here and applies to EVERY authenticated
 * cookie-session request.
 *
 * Scope: only cookie sessions (`locals.session`) with a team — API-key / SCIM /
 * OAuth-token callers have no session and are unaffected. Escape hatches
 * (enrollment page + its API endpoints, logout) are whitelisted. Non-route
 * requests (assets, `route.id === null`) are skipped. Blocked users get a 403
 * `mfa_enrollment_required` for API/JSON and a 303 → /enforce-mfa for navigations.
 */
const ENFORCE_MFA_PATH = '/enforce-mfa';
function isMfaGateWhitelisted(path: string): boolean {
	return (
		path === ENFORCE_MFA_PATH ||
		path === '/logout' ||
		path.startsWith('/api/mfa.') ||
		path.startsWith('/api/passkeys.')
	);
}
const mfaEnforcementHandle: Handle = async ({ event, resolve }) => {
	const { user, session, db } = event.locals;
	const path = event.url.pathname;
	if (session && user?.teamId && event.route.id && !isMfaGateWhitelisted(path)) {
		const [team] = await db
			.select({ enforceMfa: teams.enforceMfa })
			.from(teams)
			.where(eq(teams.id, user.teamId))
			.limit(1);
		if (
			team?.enforceMfa &&
			(await isMfaGateBlocking(db, {
				enforceMfa: true,
				userId: user.id,
				authMethod: session.authMethod ?? null,
			}))
		) {
			if (path.startsWith('/api/')) {
				return json(
					{
						ok: false,
						error: 'Two-factor enrollment required.',
						code: 'mfa_enrollment_required',
					},
					{ status: 403 }
				);
			}
			throw redirect(303, ENFORCE_MFA_PATH);
		}
	}
	return resolve(event);
};

export const handle = sequence(
	docsPathRedirectHandle,
	wellKnownOAuthHandle,
	i18nHandle,
	dbHandle,
	correlationIdHandle,
	metricsHandle,
	corsPreflightHandle,
	authHandle,
	mfaEnforcementHandle,
	rateLimitHandle,
	securityHandle
);

/**
 * L-12: explicit error hook so the redaction guarantee is asserted, not implicit.
 * Unexpected (non-HttpError) throws are logged in full server-side with a
 * correlation id + route/method, while the client receives only a generic
 * message and that id — never a stack trace or internal detail, regardless of
 * adapter/dev-flag configuration. Expected `error(4xx, …)` throws are handled by
 * SvelteKit before reaching here and keep their author-provided message.
 */
export const handleError: HandleServerError = ({ error, event, status, message }) => {
	// 404 and other expected client errors: pass through without noise.
	if (status === 404) return { message };

	// Reuse the request's correlation ID so the error ties back to its log trail.
	const errorId = getCorrelationId() ?? randomUUID();
	logger.error('Unhandled server error', {
		errorId,
		status,
		route: event.route.id,
		method: event.request.method,
		error,
	});
	// E4.4 — report the 5xx to the error tracker (no-op unless SENTRY_DSN is set).
	// handleError never fires for expected error(4xx), so this is 5xx-only by design.
	getErrorTracker().captureException(error, {
		transaction: event.route.id ?? undefined,
		tags: { status, method: event.request.method },
		extra: { errorId },
	});
	return { message: 'Internal Error', id: errorId };
};
