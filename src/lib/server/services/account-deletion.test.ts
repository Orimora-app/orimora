/**
 * Integration tests for the F-03-006 two-step account-deletion flow.
 *
 * Pre-fix `POST /api/users.delete` deleted on a single Cookie-authenticated
 * request — Account-Loss-by-Click. Post-fix this is split into:
 *
 *   1. `requestAccountDeletion`     — generates a hashed 1 h token, returns
 *                                     identity info for the email layer.
 *   2. `peekAccountDeletionToken`   — non-mutating validity check used by
 *                                     the confirm-page's `load` function.
 *                                     Critical for safety against email
 *                                     link-preview bots (Outlook Safe Links
 *                                     et al.) which would otherwise claim
 *                                     the token on prefetch.
 *   3. `confirmAccountDeletion`     — atomically claims the token via a
 *                                     single `UPDATE … RETURNING` (mirrors
 *                                     F-01-009 magic-link race defense),
 *                                     soft-deletes, revokes ALL sessions.
 *
 * Pinned invariants:
 *  - request returns identity info; token is NOT the at-rest hash
 *  - peek does NOT mutate the row (smoking-gun: token still claimable after)
 *  - confirm is atomic: 10 concurrent claims → exactly 1 success, 9 errors
 *  - confirm revokes EVERY session of the user (not just the caller's)
 *  - already-suspended user cannot trigger or be confirmed (idempotent guard)
 *  - expired tokens are rejected by both peek and confirm
 *  - cancelAccountDeletion clears the pending request
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import {
	requestAccountDeletion,
	confirmAccountDeletion,
	peekAccountDeletionToken,
	cancelAccountDeletion,
} from './account-deletion';
import { deleteUserAccount } from './users';
import { userIdentityRepository } from '../repositories/userIdentityRepository';
import { userIdentities } from '../db/schema';
import { createApiKey, validateApiKey } from './api-keys';
import { sessions, users } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';

describe('account-deletion service (F-03-006)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;

	beforeAll(async () => {
		const seed = await seedTestTeam('acctdel-' + Date.now(), getDb());
		teamId = seed.team.id;
	});

	async function makeUser(opts: {
		email: string;
		name?: string;
		locale?: string;
		suspended?: boolean;
	}): Promise<string> {
		const db = getDb();
		const u = takeFirst(
			await db
				.insert(users)
				.values({
					email: opts.email,
					name: opts.name ?? 'Default Name',
					teamId,
					role: 'member',
					locale: opts.locale ?? 'en',
					suspendedAt: opts.suspended ? new Date() : null,
				})
				.returning(),
			'account-deletion:makeUser'
		);
		return u.id;
	}

	async function makeSession(userId: string): Promise<string> {
		const db = getDb();
		// `sessions.id` is a TEXT primary key (no DB default — ID is generated
		// in the auth layer via `crypto.randomBytes`). Mirror that here so
		// the test setup matches production semantics.
		const id = randomBytes(24).toString('base64url');
		const s = takeFirst(
			await db
				.insert(sessions)
				.values({
					id,
					userId,
					expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
				})
				.returning(),
			'account-deletion:makeSession'
		);
		return s.id;
	}

	describe('requestAccountDeletion', () => {
		it('returns identity info + raw token (token is NOT the at-rest hash)', async () => {
			const db = getDb();
			const userId = await makeUser({
				email: `req-${Date.now()}@example.com`,
				name: 'Alice',
				locale: 'de',
			});

			const result = await requestAccountDeletion(db, userId);
			expect(result).not.toBeNull();
			expect(result!.email).toContain('req-');
			expect(result!.userName).toBe('Alice');
			expect(result!.locale).toBe('de');
			expect(result!.token).toMatch(/^[a-f0-9]{64}$/);

			// At-rest must be the HASH, not the raw token (otherwise a DB
			// dump would let an attacker forge confirm requests).
			const row = takeFirst(
				await db
					.select({ stored: users.accountDeletionToken })
					.from(users)
					.where(eq(users.id, userId))
					.limit(1),
				'account-deletion:rowAtRest'
			);
			expect(row.stored).not.toBe(result!.token);
			expect(row.stored).toMatch(/^[a-f0-9]{64}$/);
		});

		it("falls back userName to 'there' on empty name", async () => {
			const db = getDb();
			const userId = await makeUser({
				email: `req-noname-${Date.now()}@example.com`,
				name: '',
			});
			const result = await requestAccountDeletion(db, userId);
			expect(result!.userName).toBe('there');
		});

		it('returns null for already-suspended user (no token generation)', async () => {
			const db = getDb();
			const userId = await makeUser({
				email: `suspended-${Date.now()}@example.com`,
				suspended: true,
			});

			const result = await requestAccountDeletion(db, userId);
			expect(result).toBeNull();

			// Critical: even though we did UPDATE the row to write the token
			// before noticing the suspended state, the function must NOT
			// return the token. (Implementation detail: it returns null AFTER
			// the UPDATE; if a future refactor re-orders this, the hash would
			// be left in the DB but unreachable, which is the safer half.)
		});

		it('overwrites prior pending request (only one in-flight token)', async () => {
			const db = getDb();
			const userId = await makeUser({ email: `overwrite-${Date.now()}@example.com` });

			const r1 = await requestAccountDeletion(db, userId);
			const r2 = await requestAccountDeletion(db, userId);

			expect(r1).not.toBeNull();
			expect(r2).not.toBeNull();
			expect(r1!.token).not.toBe(r2!.token);

			// The OLD token must no longer be valid.
			const peek1 = await peekAccountDeletionToken(db, r1!.token);
			expect('error' in peek1).toBe(true);

			// The NEW token must work.
			const peek2 = await peekAccountDeletionToken(db, r2!.token);
			expect('error' in peek2).toBe(false);
		});
	});

	describe('peekAccountDeletionToken — non-mutating validity check', () => {
		it('returns email + expiry for a valid token AND does NOT consume it', async () => {
			const db = getDb();
			const userId = await makeUser({ email: `peek-${Date.now()}@example.com` });
			const req = await requestAccountDeletion(db, userId);
			const token = req!.token;

			const peek = await peekAccountDeletionToken(db, token);
			expect('error' in peek).toBe(false);
			const ok = peek as { email: string; expiresAt: Date };
			expect(ok.email).toBe(req!.email);
			expect(ok.expiresAt.getTime()).toBeGreaterThan(Date.now());

			// Smoking-gun: token must still be claimable. If peek mutated
			// (e.g. by clearing the hash), the second peek would fail.
			const peek2 = await peekAccountDeletionToken(db, token);
			expect('error' in peek2).toBe(false);
		});

		it('rejects unknown tokens', async () => {
			const db = getDb();
			const result = await peekAccountDeletionToken(db, 'nonsense-' + Date.now());
			expect('error' in result).toBe(true);
		});

		it('rejects expired tokens', async () => {
			const db = getDb();
			const userId = await makeUser({ email: `expired-${Date.now()}@example.com` });
			const req = await requestAccountDeletion(db, userId);

			await db
				.update(users)
				.set({ accountDeletionTokenExpiresAt: new Date(Date.now() - 60_000) })
				.where(eq(users.id, userId));

			const result = await peekAccountDeletionToken(db, req!.token);
			expect('error' in result).toBe(true);
			expect((result as { error: string }).error).toMatch(/expired/i);
		});

		it('rejects tokens belonging to a now-suspended user', async () => {
			const db = getDb();
			const userId = await makeUser({ email: `peek-susp-${Date.now()}@example.com` });
			const req = await requestAccountDeletion(db, userId);

			await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, userId));

			const result = await peekAccountDeletionToken(db, req!.token);
			expect('error' in result).toBe(true);
		});
	});

	describe('confirmAccountDeletion', () => {
		it('claims the token, soft-deletes the user, revokes ALL their sessions', async () => {
			const db = getDb();
			const userId = await makeUser({
				email: `confirm-${Date.now()}@example.com`,
				name: 'Bob',
			});
			await makeSession(userId);
			await makeSession(userId);
			await makeSession(userId);

			const req = await requestAccountDeletion(db, userId);
			const result = await confirmAccountDeletion(db, req!.token);
			expect('error' in result).toBe(false);
			const ok = result as { userId: string; email: string };
			expect(ok.userId).toBe(userId);

			// User row is anonymised + suspended.
			const post = takeFirst(
				await db
					.select({
						email: users.email,
						name: users.name,
						teamId: users.teamId,
						suspendedAt: users.suspendedAt,
						accountDeletionToken: users.accountDeletionToken,
					})
					.from(users)
					.where(eq(users.id, userId))
					.limit(1),
				'account-deletion:postConfirm'
			);
			expect(post.email).toMatch(/^deleted\+/);
			expect(post.name).toBe('Deleted User');
			expect(post.teamId).toBeNull();
			expect(post.suspendedAt).not.toBeNull();
			expect(post.accountDeletionToken).toBeNull();

			// Every session of the user is gone.
			const remaining = await db
				.select({ id: sessions.id })
				.from(sessions)
				.where(eq(sessions.userId, userId));
			expect(remaining).toHaveLength(0);
		});

		it('rejects an unknown token (no leak)', async () => {
			const db = getDb();
			const result = await confirmAccountDeletion(db, 'not-a-token-' + Date.now());
			expect('error' in result).toBe(true);
			expect((result as { error: string }).error).toMatch(/Invalid or expired/i);
		});

		it('rejects an expired token (defense-in-depth, expiry-WHERE)', async () => {
			const db = getDb();
			const userId = await makeUser({ email: `confirm-exp-${Date.now()}@example.com` });
			const req = await requestAccountDeletion(db, userId);

			await db
				.update(users)
				.set({ accountDeletionTokenExpiresAt: new Date(Date.now() - 60_000) })
				.where(eq(users.id, userId));

			const result = await confirmAccountDeletion(db, req!.token);
			expect('error' in result).toBe(true);
		});

		it('is atomic: 10 concurrent claims → exactly 1 success', async () => {
			const db = getDb();
			const userId = await makeUser({
				email: `race-${Date.now()}@example.com`,
				name: 'Race',
			});
			const req = await requestAccountDeletion(db, userId);
			const token = req!.token;

			const results = await Promise.allSettled(
				Array.from({ length: 10 }, () => confirmAccountDeletion(db, token))
			);

			const successes = results
				.map((r) => (r.status === 'fulfilled' ? r.value : null))
				.filter((v) => v && !('error' in v));
			const failures = results
				.map((r) => (r.status === 'fulfilled' ? r.value : null))
				.filter((v) => v && 'error' in v);

			expect(successes).toHaveLength(1);
			expect(failures).toHaveLength(9);
		});

		it('cannot be confirmed after the user is independently suspended', async () => {
			const db = getDb();
			const userId = await makeUser({ email: `pre-susp-${Date.now()}@example.com` });
			const req = await requestAccountDeletion(db, userId);

			// Admin suspends the user out-of-band — their teamId stays set
			// but a parallel deleteUserAccount has not run. Our confirm
			// must still gracefully refuse (the WHERE clause requires a
			// non-null teamId on top of the token match).
			await db
				.update(users)
				.set({ teamId: null, suspendedAt: new Date() })
				.where(eq(users.id, userId));

			const result = await confirmAccountDeletion(db, req!.token);
			expect('error' in result).toBe(true);
		});
	});

	describe('cancelAccountDeletion', () => {
		it('clears the pending request idempotently', async () => {
			const db = getDb();
			const userId = await makeUser({ email: `cancel-${Date.now()}@example.com` });
			const req = await requestAccountDeletion(db, userId);

			await cancelAccountDeletion(db, userId);
			await cancelAccountDeletion(db, userId);

			const peek = await peekAccountDeletionToken(db, req!.token);
			expect('error' in peek).toBe(true);

			const post = takeFirst(
				await db
					.select({
						hash: users.accountDeletionToken,
						expires: users.accountDeletionTokenExpiresAt,
					})
					.from(users)
					.where(eq(users.id, userId))
					.limit(1),
				'account-deletion:postCancel'
			);
			expect(post.hash).toBeNull();
			expect(post.expires).toBeNull();
		});
	});

	describe('deleteUserAccount — full erasure (A3-H-7/H-17)', () => {
		it('revokes API keys and nulls the PII columns on the user row', async () => {
			const db = getDb();
			const seed = await seedTestTeam('erasure-' + Date.now(), db);
			const teamId = seed.team.id;
			const u = takeFirst(
				await db
					.insert(users)
					.values({
						email: `erase-${Date.now()}@example.com`,
						name: 'Erase Me',
						teamId,
						isSystemAdmin: false,
						externalId: 'idp-handle-123',
						avatarUrl: 'https://example.com/a.png',
						pendingEmail: 'new@example.com',
					})
					.returning(),
				'erasure user'
			);
			const key = await createApiKey(db, u.id, teamId, 'Erase Key');
			expect(await validateApiKey(db, key.token)).not.toBeNull();
			await userIdentityRepository.link(db, {
				userId: u.id,
				issuerKey: `test:erasure-${u.id}`,
				subject: 'provider-subject',
				emailAtLink: u.email,
			});

			const ok = await deleteUserAccount(db, u.id, teamId);
			expect(ok).toBe(true);

			// Credentials revoked.
			expect(await validateApiKey(db, key.token)).toBeNull();

			// The link to the external identity is gone: it holds the old address,
			// and it would let the provider's account back into the anonymised row.
			expect(
				await db.select().from(userIdentities).where(eq(userIdentities.userId, u.id))
			).toEqual([]);

			// PII columns nulled, row anonymised and detached from the team.
			const [after] = await db.select().from(users).where(eq(users.id, u.id));
			expect(after!.externalId).toBeNull();
			expect(after!.avatarUrl).toBeNull();
			expect(after!.pendingEmail).toBeNull();
			expect(after!.teamId).toBeNull();
			expect(after!.name).toBe('Deleted User');
			expect(after!.suspendedAt).not.toBeNull();
		});
	});

	/**
	 * D-1: a sole team administrator must not be able to delete their own
	 * account and leave the workspace with no admin (mirrors the suspend /
	 * role-change / SCIM last-admin guard A3-M-10). Enforced authoritatively in
	 * `confirmAccountDeletion`.
	 */
	describe('last-admin guard (D-1)', () => {
		it('refuses confirm when the user is the only admin (no orphaned team)', async () => {
			const db = getDb();
			const seed = await seedTestTeam('lastadmin-' + Date.now(), db); // user is the sole isSystemAdmin
			const req = await requestAccountDeletion(db, seed.user.id);
			expect(req).not.toBeNull();

			const res = await confirmAccountDeletion(db, req!.token);
			expect('error' in res).toBe(true);

			const [u] = await db
				.select({ name: users.name, suspendedAt: users.suspendedAt, teamId: users.teamId })
				.from(users)
				.where(eq(users.id, seed.user.id));
			expect(u!.name).not.toBe('Deleted User'); // not anonymised
			expect(u!.suspendedAt).toBeNull(); // not deleted
			expect(u!.teamId).toBe(seed.team.id); // still attached
		});

		it('allows confirm when another admin remains', async () => {
			const db = getDb();
			const seed = await seedTestTeam('coadmin-' + Date.now(), db);
			await db.insert(users).values({
				email: `coadmin-${Date.now()}@example.com`,
				name: 'Co Admin',
				teamId: seed.team.id,
				isSystemAdmin: true, // a second admin → deleting the first won't orphan the team
			});

			const req = await requestAccountDeletion(db, seed.user.id);
			const res = await confirmAccountDeletion(db, req!.token);
			expect('error' in res).toBe(false);

			const [u] = await db
				.select({ name: users.name })
				.from(users)
				.where(eq(users.id, seed.user.id));
			expect(u!.name).toBe('Deleted User');
		});
	});
});
