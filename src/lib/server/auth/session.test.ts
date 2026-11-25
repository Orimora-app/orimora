/**
 * Integration tests for session helpers — focuses on the LOGIN-rotation
 * pattern that closes F-01-004 (P0 — `security.mdc` S-02 violation:
 * "Session-Rotation bei Login fehlt").
 *
 * Pre-fix behaviour: every login path called `createSession` directly,
 * leaving every previously-issued session for that user valid. Stolen
 * cookies / planted cookies / lingering sessions on lost devices all
 * survived a re-authentication.
 *
 * Post-fix invariants asserted here:
 *   1. `createLoginSession` revokes ALL prior sessions for the user before
 *      issuing the new one (no other session of that user remains valid).
 *   2. Sessions of OTHER users are untouched (per-user scope).
 *   3. The returned session ID is brand-new (no reuse) and is the only
 *      valid one immediately after the call.
 *   4. `deleteAllSessionsForUser` returns the count of revoked sessions
 *      and is a no-op (returns 0) for users with no sessions.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	cleanupExpiredSessions,
	createSession,
	createLoginSession,
	deleteAllSessionsForUser,
	validateSession,
} from './session';
import { sessions, users } from '#lib/server/db/schema/index.ts';
import { config } from '#lib/server/config.ts';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';

describe('Session helpers — F-01-004 regression (Session-Rotation bei Login)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let aliceId: string;
	let bobId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('session-' + Date.now(), db);
		teamId = seed.team.id;
		aliceId = seed.user.id;

		const bob = takeFirst(
			await db
				.insert(users)
				.values({
					email: `bob-${Date.now()}@example.com`,
					name: 'Bob',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				})
				.returning(),
			'session:bob'
		);
		bobId = bob.id;
	});

	describe('deleteAllSessionsForUser', () => {
		it('returns 0 for a user with no sessions', async () => {
			const db = getDb();
			const removed = await deleteAllSessionsForUser(db, aliceId);
			expect(removed).toBe(0);
		});

		it('removes every session for the given user and returns the count', async () => {
			const db = getDb();
			await createSession(db, aliceId);
			await createSession(db, aliceId);
			await createSession(db, aliceId);

			const removed = await deleteAllSessionsForUser(db, aliceId);
			expect(removed).toBe(3);

			const remaining = await db
				.select({ id: sessions.id })
				.from(sessions)
				.where(eq(sessions.userId, aliceId));
			expect(remaining).toHaveLength(0);
		});

		it("does NOT touch other users' sessions", async () => {
			const db = getDb();
			const aliceSid = await createSession(db, aliceId);
			const bobSid1 = await createSession(db, bobId);
			const bobSid2 = await createSession(db, bobId);

			const removed = await deleteAllSessionsForUser(db, aliceId);
			expect(removed).toBe(1);

			const aliceRemaining = await db
				.select({ id: sessions.id })
				.from(sessions)
				.where(eq(sessions.userId, aliceId));
			expect(aliceRemaining).toHaveLength(0);

			const bobRemaining = await db
				.select({ id: sessions.id })
				.from(sessions)
				.where(eq(sessions.userId, bobId));
			expect(bobRemaining.map((r) => r.id).sort()).toEqual([bobSid1, bobSid2].sort());

			expect(aliceSid).toBeDefined();

			await deleteAllSessionsForUser(db, bobId);
		});
	});

	describe('createLoginSession (the F-01-004 fix)', () => {
		it('issues a brand-new session ID and revokes ALL prior sessions for that user', async () => {
			const db = getDb();
			const oldSid1 = await createSession(db, aliceId);
			const oldSid2 = await createSession(db, aliceId);

			expect(await validateSession(db, oldSid1)).not.toBeNull();
			expect(await validateSession(db, oldSid2)).not.toBeNull();

			const newSid = await createLoginSession(db, aliceId);

			expect(newSid).not.toBe(oldSid1);
			expect(newSid).not.toBe(oldSid2);

			expect(await validateSession(db, oldSid1)).toBeNull();
			expect(await validateSession(db, oldSid2)).toBeNull();

			const valid = await validateSession(db, newSid);
			expect(valid).not.toBeNull();
			expect(valid?.user.id).toBe(aliceId);

			const aliceSessions = await db
				.select({ id: sessions.id })
				.from(sessions)
				.where(eq(sessions.userId, aliceId));
			expect(aliceSessions).toHaveLength(1);
			expect(aliceSessions[0]!.id).toBe(newSid);

			await deleteAllSessionsForUser(db, aliceId);
		});

		it('does NOT revoke sessions of OTHER users (per-user scope)', async () => {
			const db = getDb();
			const bobSid = await createSession(db, bobId);

			await createLoginSession(db, aliceId);

			const bobValid = await validateSession(db, bobSid);
			expect(bobValid).not.toBeNull();
			expect(bobValid?.user.id).toBe(bobId);

			await deleteAllSessionsForUser(db, aliceId);
			await deleteAllSessionsForUser(db, bobId);
		});

		it('works as a first-time login (no prior sessions to revoke)', async () => {
			const db = getDb();
			const removed = await deleteAllSessionsForUser(db, aliceId);
			expect(removed).toBe(0);

			const sid = await createLoginSession(db, aliceId);
			const valid = await validateSession(db, sid);
			expect(valid).not.toBeNull();
			expect(valid?.user.id).toBe(aliceId);

			await deleteAllSessionsForUser(db, aliceId);
		});

		it('a stolen cookie value (from before the user re-authenticated) is no longer valid (session-fixation defence)', async () => {
			const db = getDb();
			const attackerKnownSid = await createSession(db, aliceId);
			expect(await validateSession(db, attackerKnownSid)).not.toBeNull();

			const newSid = await createLoginSession(db, aliceId);
			expect(newSid).not.toBe(attackerKnownSid);

			expect(await validateSession(db, attackerKnownSid)).toBeNull();

			await deleteAllSessionsForUser(db, aliceId);
		});
	});

	/**
	 * F-01-006 — Idle-Session-Timeout (security.mdc S-02).
	 *
	 * The schema migration backfills `last_activity_at = NOW()` so existing
	 * sessions don't get killed at deploy time. From there on, every
	 * authenticated request bumps the column (throttled SQL-side to once
	 * per 5 min). A session whose `last_activity_at` falls behind the
	 * configured idle threshold is invalidated even if the absolute
	 * 30-day expiry has not yet elapsed.
	 *
	 * The tests below back-date `last_activity_at` directly via UPDATE
	 * because waiting 7 real days inside a vitest run is not viable.
	 */
	describe('idle-session timeout (F-01-006)', () => {
		it('default config exposes a positive sessionIdleTimeoutDays', () => {
			expect(config.sessionIdleTimeoutDays).toBeGreaterThan(0);
		});

		it('validateSession deletes a session whose last_activity_at is older than the idle threshold', async () => {
			const db = getDb();
			const sid = await createSession(db, aliceId);

			// Back-date last_activity_at past the configured idle window.
			const idleDays = config.sessionIdleTimeoutDays;
			const wayPast = new Date(Date.now() - (idleDays + 1) * 24 * 60 * 60 * 1000);
			await db.update(sessions).set({ lastActivityAt: wayPast }).where(eq(sessions.id, sid));

			const result = await validateSession(db, sid);
			expect(result).toBeNull();

			const remaining = await db
				.select({ id: sessions.id })
				.from(sessions)
				.where(eq(sessions.id, sid));
			expect(remaining).toHaveLength(0);

			await deleteAllSessionsForUser(db, aliceId);
		});

		it('validateSession KEEPS a session whose last_activity_at is within the idle threshold', async () => {
			const db = getDb();
			const sid = await createSession(db, aliceId);

			const idleDays = config.sessionIdleTimeoutDays;
			const yesterdayish = new Date(
				Date.now() - Math.max(1, idleDays - 1) * 24 * 60 * 60 * 1000
			);
			await db
				.update(sessions)
				.set({ lastActivityAt: yesterdayish })
				.where(eq(sessions.id, sid));

			const result = await validateSession(db, sid);
			expect(result).not.toBeNull();
			expect(result?.session.id).toBe(sid);

			await deleteAllSessionsForUser(db, aliceId);
		});

		it('activity bump: a stale session (older than 5-min throttle) gets last_activity_at refreshed by validateSession', async () => {
			const db = getDb();
			const sid = await createSession(db, aliceId);

			// Back-date BEYOND the 5-min throttle window so the bump fires.
			const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
			await db
				.update(sessions)
				.set({ lastActivityAt: tenMinutesAgo })
				.where(eq(sessions.id, sid));

			const before = await db
				.select({ ts: sessions.lastActivityAt })
				.from(sessions)
				.where(eq(sessions.id, sid));
			expect(before[0]?.ts.getTime()).toBeLessThan(Date.now() - 9 * 60 * 1000);

			const result = await validateSession(db, sid);
			expect(result).not.toBeNull();

			// Bump is fire-and-forget; poll briefly for it to settle (<500ms in
			// localhost postgres). Failing to bump within the budget would
			// indicate the WHERE clause is too restrictive or the UPDATE is
			// silently swallowed.
			const deadline = Date.now() + 1000;
			let bumpedTs: Date | undefined;
			while (Date.now() < deadline) {
				const probe = await db
					.select({ ts: sessions.lastActivityAt })
					.from(sessions)
					.where(eq(sessions.id, sid));
				const ts = probe[0]?.ts;
				if (ts && ts.getTime() > tenMinutesAgo.getTime() + 1000) {
					bumpedTs = ts;
					break;
				}
				await new Promise((r) => setTimeout(r, 25));
			}
			expect(bumpedTs).toBeDefined();
			expect(bumpedTs!.getTime()).toBeGreaterThan(Date.now() - 5000);

			await deleteAllSessionsForUser(db, aliceId);
		});

		it('activity bump throttle: a fresh session (newer than 5-min window) is NOT updated by validateSession (no DB hot-spot)', async () => {
			const db = getDb();
			const sid = await createSession(db, aliceId);

			const fresh = new Date(Date.now() - 30 * 1000);
			await db.update(sessions).set({ lastActivityAt: fresh }).where(eq(sessions.id, sid));

			await validateSession(db, sid);

			// Wait long enough that any fire-and-forget UPDATE would have
			// committed. The throttle WHERE clause matches no rows, so the
			// timestamp must remain unchanged.
			await new Promise((r) => setTimeout(r, 200));

			const after = await db
				.select({ ts: sessions.lastActivityAt })
				.from(sessions)
				.where(eq(sessions.id, sid));
			expect(after[0]?.ts.getTime()).toBe(fresh.getTime());

			await deleteAllSessionsForUser(db, aliceId);
		});
	});

	describe('cleanupExpiredSessions extension (F-01-006)', () => {
		it('removes both absolute-expired AND idle-expired sessions in one pass', async () => {
			const db = getDb();

			// Three sessions covering each path:
			//   1. fresh             → KEPT
			//   2. absolute-expired  → REMOVED (expires_at < NOW)
			//   3. idle-expired      → REMOVED (last_activity_at < NOW - idleDays)
			const fresh = await createSession(db, aliceId);
			const absExpired = await createSession(db, aliceId);
			const idleExpired = await createSession(db, aliceId);

			await db
				.update(sessions)
				.set({ expiresAt: new Date(Date.now() - 60 * 1000) })
				.where(eq(sessions.id, absExpired));

			const idleDays = config.sessionIdleTimeoutDays;
			await db
				.update(sessions)
				.set({
					lastActivityAt: new Date(Date.now() - (idleDays + 1) * 24 * 60 * 60 * 1000),
				})
				.where(eq(sessions.id, idleExpired));

			const removed = await cleanupExpiredSessions(db);
			expect(removed).toBeGreaterThanOrEqual(2);

			const remaining = await db
				.select({ id: sessions.id })
				.from(sessions)
				.where(eq(sessions.userId, aliceId));
			const remainingIds = remaining.map((r) => r.id);
			expect(remainingIds).toContain(fresh);
			expect(remainingIds).not.toContain(absExpired);
			expect(remainingIds).not.toContain(idleExpired);

			await deleteAllSessionsForUser(db, aliceId);
		});
	});
});
