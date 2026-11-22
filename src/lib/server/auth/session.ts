import { randomBytes } from 'crypto';
import { and, eq, lt, or } from 'drizzle-orm';
import type { DbOrTx } from '../db';
import { sessions, users } from '../db/schema';
import type { User } from '../db/schema';
import { config } from '../config';
import { logger } from '../logger';
import type { Capability } from '../policies/capabilities';
import { loadUserCapabilities } from '../services/capabilities';

const SESSION_COOKIE = 'session';
const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How often `validateSession` is allowed to refresh `last_activity_at` for
 * a given session. Prevents the row from becoming a write hot-spot when
 * a single user fires many requests per second (typical SPA navigation,
 * polling endpoints, AI streaming). 5 minutes matches the recommended
 * value in OWASP ASVS §3.3 and is small enough that the idle timeout
 * remains accurate to within ±5 min.
 *
 * The throttle is enforced SQL-side
 * (`UPDATE ... WHERE last_activity_at < $cutoff`) so it is
 * multi-instance-safe and stateless — no application-level cache to leak
 * memory or drift between Node processes. The cutoff is a fully
 * parametrised timestamp (no string interpolation into SQL), avoiding
 * any chance of injection from environment-controlled config values.
 */
const ACTIVITY_THROTTLE_MS = 5 * 60 * 1000;

/**
 * Cookie `maxAge` in seconds (30 days — matches the absolute session
 * timeout). The idle timeout is enforced server-side in `validateSession`
 * regardless of the cookie's lifetime.
 */
export const SESSION_COOKIE_MAX_AGE_SEC = Math.floor(SESSION_DURATION_MS / 1000);

/**
 * Returns the idle-cutoff Date past which a session is considered
 * inactive, or `null` if the operator disabled idle expiry by setting
 * `SESSION_IDLE_TIMEOUT_DAYS <= 0`. Computing the cutoff in JS lets us
 * pass a fully parametrised timestamp to the database (no `sql.raw`).
 */
function idleCutoff(now: Date = new Date()): Date | null {
	const days = config.sessionIdleTimeoutDays;
	if (!Number.isFinite(days) || days <= 0) return null;
	return new Date(now.getTime() - Math.floor(days) * DAY_MS);
}

export type SessionUser = Pick<
	User,
	| 'id'
	| 'email'
	| 'name'
	| 'teamId'
	| 'gamificationOptOut'
	| 'timezone'
	| 'locale'
	| 'preferences'
	| 'suspendedAt'
	| 'avatarUrl'
	| 'isSystemAdmin'
> & {
	/**
	 * Effective capabilities for this user (union of all group caps in
	 * the user's current team). System-admins carry the wildcard sentinel
	 * `'*'` so downstream `can()` checks bypass without reloading.
	 * Loaded eagerly in `validateSession` — single round-trip with the
	 * session lookup so authHandle stays trivial.
	 */
	capabilities: Set<Capability>;
};

// ADR 0004 Phase 1.3 — `users.role` was removed from `SessionUser` here.
// The public API no longer exposes a role either (`/api/v1/me` dropped the
// field after its Sunset on 2026-11-15). The database column is kept
// (nullable) until Phase 2 for operators who read it via direct SQL.

/**
 * How a session was authenticated. Drives the team-enforced-MFA gate: only
 * per-team `'sso'` (OIDC/SAML against the org's trusted IdP) is exempt — MFA is
 * delegated to that IdP. A3-M-3: global social login (`'oauth_social'`,
 * Google/Microsoft) is NOT exempt — those accounts carry no guaranteed MFA, so
 * they fall through to the local-factor check like magic-link. Persisted on
 * `sessions.auth_method`.
 */
// A3-L-1: `sso` means SSO where the IdP asserted MFA (amr/AuthnContext); the gate
// exempts it. `sso_no_mfa` is SSO with no MFA signal — NOT gate-exempt, so a user
// under team-enforced MFA still needs a local factor.
export type AuthMethod = 'magic_link' | 'sso' | 'sso_no_mfa' | 'passkey' | 'oauth_social';

export interface ValidSession {
	user: SessionUser;
	session: { id: string; userId: string; authMethod: string | null };
	/** `scripts/reset-mfa.mjs` removed this account's second factor; the trace is still to be written. */
	operatorMfaResetPending: boolean;
}

/**
 * Generates a new session for the given user and persists it to the database.
 */
export async function createSession(
	db: DbOrTx,
	userId: string,
	authMethod: AuthMethod = 'magic_link'
): Promise<string> {
	const id = randomBytes(32).toString('hex');
	const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

	await db.insert(sessions).values({ id, userId, expiresAt, authMethod });
	return id;
}

/**
 * Validates a session ID and returns the associated user if valid.
 * Returns null if the session is expired (absolute or idle), missing, the
 * user is suspended, or the user doesn't exist.
 *
 * Side effect on success: refreshes `sessions.last_activity_at` to NOW(),
 * but throttled — at most one UPDATE per session per
 * {@link ACTIVITY_THROTTLE_MS}. The throttle is enforced in the WHERE
 * clause (`AND last_activity_at < $cutoff`) so concurrent requests from
 * the same session can race without risking duplicate work; Postgres'
 * row lock serialises them and exactly one wins. The 0-row outcome is
 * the common case (intentional no-op) and costs only an index lookup.
 */
export async function validateSession(db: DbOrTx, sessionId: string): Promise<ValidSession | null> {
	const result = await db
		.select({
			sessionId: sessions.id,
			userId: sessions.userId,
			expiresAt: sessions.expiresAt,
			lastActivityAt: sessions.lastActivityAt,
			authMethod: sessions.authMethod,
			user: {
				id: users.id,
				email: users.email,
				name: users.name,
				isSystemAdmin: users.isSystemAdmin,
				teamId: users.teamId,
				gamificationOptOut: users.gamificationOptOut,
				timezone: users.timezone,
				locale: users.locale,
				preferences: users.preferences,
				suspendedAt: users.suspendedAt,
				avatarUrl: users.avatarUrl,
			},
			mfaOperatorResetAt: users.mfaOperatorResetAt,
		})
		.from(sessions)
		.innerJoin(users, eq(sessions.userId, users.id))
		.where(eq(sessions.id, sessionId))
		.limit(1);

	const row = result[0];
	if (!row) return null;

	const now = new Date();
	if (row.expiresAt < now) {
		await db.delete(sessions).where(eq(sessions.id, sessionId));
		logger.info('Session deleted: absolute timeout reached', {
			sessionId,
			userId: row.userId,
		});
		return null;
	}

	const cutoff = idleCutoff(now);
	if (cutoff && row.lastActivityAt < cutoff) {
		await db.delete(sessions).where(eq(sessions.id, sessionId));
		logger.info('Session deleted: idle timeout reached', {
			sessionId,
			userId: row.userId,
			lastActivityAt: row.lastActivityAt.toISOString(),
			idleDays: config.sessionIdleTimeoutDays,
		});
		return null;
	}

	if (row.user.suspendedAt) {
		await db.delete(sessions).where(eq(sessions.id, sessionId));
		return null;
	}

	// Capabilities are loaded here (not in authHandle) so the SessionUser
	// is fully self-contained — any layer that has `event.locals.user` also
	// has `event.locals.user.capabilities` without a second roundtrip.
	// System-admins skip the join entirely; the wildcard sentinel signals
	// `can()` to short-circuit.
	const capabilities: Set<Capability> = row.user.isSystemAdmin
		? new Set<Capability>(['*' as Capability])
		: row.user.teamId
			? await loadUserCapabilities(db, row.user.id, row.user.teamId)
			: new Set<Capability>();

	// Throttled activity bump. Fire-and-forget — the response should not
	// block on this best-effort write. If the request happens within the
	// throttle window of the previous one, the WHERE clause matches no
	// rows and Postgres treats it as a cheap no-op.
	const throttleCutoff = new Date(now.getTime() - ACTIVITY_THROTTLE_MS);
	void db
		.update(sessions)
		.set({ lastActivityAt: now })
		.where(and(eq(sessions.id, sessionId), lt(sessions.lastActivityAt, throttleCutoff)))
		.catch((err) => {
			logger.warn('Failed to bump session.last_activity_at', {
				sessionId,
				error: err instanceof Error ? err.message : String(err),
			});
		});

	return {
		user: { ...row.user, capabilities },
		session: { id: row.sessionId, userId: row.userId, authMethod: row.authMethod },
		operatorMfaResetPending: row.mfaOperatorResetAt !== null,
	};
}

/**
 * Deletes a session from the database (logout).
 */
export async function deleteSession(db: DbOrTx, sessionId: string): Promise<void> {
	await db.delete(sessions).where(eq(sessions.id, sessionId));
}

/**
 * Deletes ALL sessions for a given user (across every device / browser).
 *
 * Used as part of the session-rotation pattern at login (closes F-01-004,
 * `security.mdc` S-02 violation): when a user re-authenticates, every
 * previously-issued session for that user is revoked before the new one is
 * issued. This protects against:
 *
 *   - **Session fixation**: a session ID an attacker may have planted in the
 *     victim's browser can no longer survive a successful login.
 *   - **Credential theft**: if an attacker is currently logged in with the
 *     victim's stolen credentials, the legit user's next login forcibly
 *     terminates the attacker's sessions.
 *
 * Trade-off (deliberate): logging in on phone kills laptop sessions and
 * vice-versa. This matches the strict policy in `security.mdc`.
 *
 * Returns the number of sessions removed (useful for logging / auditing).
 */
export async function deleteAllSessionsForUser(db: DbOrTx, userId: string): Promise<number> {
	const result = await db
		.delete(sessions)
		.where(eq(sessions.userId, userId))
		.returning({ id: sessions.id });
	return result.length;
}

/**
 * Generates a fresh session for a user as part of the LOGIN flow.
 *
 * Wraps `deleteAllSessionsForUser` + `createSession`: every call atomically
 * (from the caller's POV) revokes prior sessions and returns a brand-new
 * session ID. Use this — not the lower-level `createSession` — from every
 * authentication path (Magic-Link, OAuth callbacks, Passkey, Invite-accept).
 *
 * Implementation note: we run the two operations sequentially rather than
 * inside a single `db.transaction()` because `createSession` already gives
 * us a fresh random ID that no caller could have observed before this call
 * returns; the small window where the user has zero sessions is not
 * exploitable. Wrapping them in a transaction would block other queries
 * on the postgres-js single-connection model and is not required for
 * correctness.
 *
 * Closes F-01-004 (P0).
 */
export async function createLoginSession(
	db: DbOrTx,
	userId: string,
	authMethod: AuthMethod = 'magic_link'
): Promise<string> {
	await deleteAllSessionsForUser(db, userId);
	return createSession(db, userId, authMethod);
}

/**
 * Deletes all expired sessions (called by cron). Removes both:
 *
 *   - Absolute-expired sessions (`expires_at < NOW()`).
 *   - Idle-expired sessions (`last_activity_at < NOW() - idle_threshold`),
 *     when the idle timeout is enabled. Catches the long tail of sessions
 *     that nobody re-validated to trigger lazy cleanup in
 *     {@link validateSession}.
 *
 * Both classes are removed in a single DELETE so the index on
 * `last_activity_at` can short-circuit the scan.
 */
export async function cleanupExpiredSessions(db: DbOrTx): Promise<number> {
	const now = new Date();
	const cutoff = idleCutoff(now);
	const condition = cutoff
		? or(lt(sessions.expiresAt, now), lt(sessions.lastActivityAt, cutoff))
		: lt(sessions.expiresAt, now);
	const result = await db.delete(sessions).where(condition).returning();
	return result.length;
}

export { SESSION_COOKIE };
