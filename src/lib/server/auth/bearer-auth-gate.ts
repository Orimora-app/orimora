/**
 * Bearer-token brute-force gates for the auth hook (TA-04, closes F-01-012 /
 * F-03-012 for both the API-key and SCIM-token surfaces).
 *
 * Extracted from `hooks.server.ts` so the wiring is unit-testable in isolation:
 * the hook is excluded from coverage and can only be exercised end-to-end, which
 * left these security-critical branches unverified. The invariants pinned here:
 *
 *   - A legitimate caller with a valid token is NEVER throttled: successful
 *     validations do NOT bump the per-IP failure counter.
 *   - Every rejected attempt (invalid token, suspended owner, orphaned key, DB
 *     error) bumps the counter — so a scanner exhausts the budget.
 *   - Once the budget is spent the DB lookup is SKIPPED entirely (fail-closed on
 *     Redis-down too), removing the DB-load amplification.
 *
 * The gate primitives (`peekRateLimit` read-only / `recordRateLimitHit`) are
 * themselves covered in `rate-limit.test.ts`; this module covers their wiring.
 */
import { and, eq } from 'drizzle-orm';
import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { users } from '#lib/server/db/schema/index.ts';
import { validateApiKey, type ValidatedApiKey } from '#lib/server/services/api-keys.ts';
import { validateScimToken, type ValidatedScimToken } from '#lib/server/services/scim-tokens.ts';
import { peekRateLimit, recordRateLimitHit } from '#lib/server/rate-limit.ts';
import { logger } from '#lib/server/logger.ts';
import { pseudonymiseIpForLogs } from '#lib/server/auth/log-pii.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import type { SessionUser } from '#lib/server/auth/session.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

/**
 * After this many rejected validations within the window, the gate short-circuits
 * subsequent attempts from that IP without touching the DB. 10 fails / 5 min ≈ one
 * attempt every 30s before throttle — harmless for a misconfigured client (one
 * retry burst on deploy), brutal for a brute-force scanner.
 */
export const BEARER_FAIL_LIMIT = 10;
export const BEARER_FAIL_WINDOW_SEC = 300;

export interface ApiKeyAuthOutcome {
	/** The authenticated user (capabilities empty per ADR 0004), or null. */
	user: SessionUser | null;
	apiKey: ValidatedApiKey | null;
	/** True when the brute-force gate short-circuited the DB lookup. */
	throttled: boolean;
}

/**
 * Resolves `Bearer kb_…` API-key auth behind the brute-force gate. Returns the
 * user + key on success, or null with `throttled` signalling whether the DB
 * lookup was skipped. The caller mirrors the result onto `event.locals`.
 */
export async function resolveApiKeyAuth(
	db: Db,
	rawToken: string,
	clientIpRaw: string
): Promise<ApiKeyAuthOutcome> {
	// A3-L-18: raw IP only for the (non-logged) rate-limit key; pseudonymise for logs.
	const clientIp = pseudonymiseIpForLogs(clientIpRaw);
	const failKey = `apikey-fail:ip:${clientIpRaw}`;

	// Fail-closed on Redis-down (F-03-012): an unavailable throttle is treated as
	// "engaged" so an attacker can't enumerate keys at line speed during an outage.
	const peek = await peekRateLimit(failKey, { max: BEARER_FAIL_LIMIT, failClosed: true });
	if (!peek.allowed) {
		logger.warn('API key brute-force throttle hit — skipping DB lookup', {
			clientIp,
			failures: peek.current,
		});
		return { user: null, apiKey: null, throttled: true };
	}

	try {
		const validated = await validateApiKey(db, rawToken);
		if (validated) {
			const [user] = await db
				.select()
				.from(users)
				.where(and(eq(users.id, validated.userId), eq(users.teamId, validated.teamId)))
				.limit(1);
			if (user && !user.suspendedAt) {
				// API-key auth intentionally does NOT preload capabilities (ADR 0004);
				// routes that need them call requireApiOrCapability on demand. The
				// empty Set keeps the SessionUser shape satisfied.
				return {
					user: { ...user, capabilities: new Set<Capability>() },
					apiKey: validated,
					throttled: false,
				};
			}
			if (user?.suspendedAt) {
				await recordRateLimitHit(failKey, BEARER_FAIL_WINDOW_SEC);
				logger.warn('API key used by suspended user', { userId: user.id, clientIp });
			} else {
				await recordRateLimitHit(failKey, BEARER_FAIL_WINDOW_SEC);
				logger.warn('API key references missing user (orphaned key)', {
					userId: validated.userId,
					clientIp,
				});
			}
		} else {
			await recordRateLimitHit(failKey, BEARER_FAIL_WINDOW_SEC);
			logger.warn('API key validation failed', {
				clientIp,
				tokenPrefix: rawToken.slice(0, 8),
			});
		}
	} catch (err) {
		// H-1: an invalid key returns null; reaching here is an unexpected (most
		// likely DB) failure → escalate, but still fail closed (record the hit).
		await recordRateLimitHit(failKey, BEARER_FAIL_WINDOW_SEC);
		logger.error('API key validation error', { clientIp, error: err });
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'auth.apiKey.validate',
		});
	}
	return { user: null, apiKey: null, throttled: false };
}

export interface ScimTokenAuthOutcome {
	scimToken: ValidatedScimToken | null;
	throttled: boolean;
}

/**
 * Resolves `Bearer scim_…` provisioning-token auth behind the same brute-force
 * gate. On success the caller exposes the token's team via `locals.scimToken`.
 */
export async function resolveScimTokenAuth(
	db: Db,
	rawToken: string,
	clientIpRaw: string
): Promise<ScimTokenAuthOutcome> {
	const clientIp = pseudonymiseIpForLogs(clientIpRaw);
	const failKey = `scim-fail:ip:${clientIpRaw}`;

	const peek = await peekRateLimit(failKey, { max: BEARER_FAIL_LIMIT, failClosed: true });
	if (!peek.allowed) {
		logger.warn('SCIM token brute-force throttle hit — skipping DB lookup', {
			clientIp,
			failures: peek.current,
		});
		return { scimToken: null, throttled: true };
	}

	try {
		const validated = await validateScimToken(db, rawToken);
		if (validated) {
			return { scimToken: validated, throttled: false };
		}
		await recordRateLimitHit(failKey, BEARER_FAIL_WINDOW_SEC);
		logger.warn('SCIM token validation failed', {
			clientIp,
			tokenPrefix: rawToken.slice(0, 9),
		});
	} catch (err) {
		// H-1: as above — escalate the unexpected (DB) failure, fail closed.
		await recordRateLimitHit(failKey, BEARER_FAIL_WINDOW_SEC);
		logger.error('SCIM token validation error', { clientIp, error: err });
		getErrorTracker().captureException(err, {
			level: 'error',
			transaction: 'auth.scimToken.validate',
		});
	}
	return { scimToken: null, throttled: false };
}
