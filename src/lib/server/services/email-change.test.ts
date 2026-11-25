/**
 * Tests for the EC-1 dual-confirmation email change.
 *
 * The change applies ONLY after BOTH the new address (ownership) and the old
 * address (authorisation) confirm. A single token confirms one side; a hijacked
 * session alone can't complete the swap. Recovery (`adminSetUserEmail`) is the
 * system-admin escape hatch for an inaccessible old mailbox.
 *
 * Invariants asserted:
 *   1. One-sided confirmation does NOT apply the change (awaiting the other).
 *   2. Both sides confirmed (either order) → applies once, returns the F-01-003
 *      contract (previousEmail, userName, locale, newEmail) for the notification.
 *   3. Tokens are single-use — replay after completion is rejected.
 *   4. Expiry / conflict / invalid-token paths clear state and never leak.
 *   5. Reject-by-token aborts a pending change without a session.
 *   6. Recovery requires a system admin and is conflict-safe.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	requestEmailChange,
	confirmEmailChange,
	cancelEmailChangeByToken,
	adminSetUserEmail,
} from './email-change';
import { users } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';

describe('email-change — dual confirmation (EC-1)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;

	beforeAll(async () => {
		const seed = await seedTestTeam('emailchange-' + Date.now(), getDb());
		teamId = seed.team.id;
	});

	async function makeUser(opts: {
		email: string;
		name?: string;
		locale?: string;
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
				})
				.returning(),
			'email-change:makeUser'
		);
		return u.id;
	}

	async function request(userId: string, newEmail: string) {
		const req = await requestEmailChange(getDb(), userId, newEmail);
		expect('error' in req).toBe(false);
		return req as { oldToken: string; newToken: string };
	}

	it('does NOT apply the change when only the NEW address confirms', async () => {
		const db = getDb();
		const userId = await makeUser({ email: `new-only-${Date.now()}@example.com` });
		const newEmail = `new-only-target-${Date.now()}@example.com`;
		const { newToken } = await request(userId, newEmail);

		const result = await confirmEmailChange(db, newToken);
		expect(result).toMatchObject({ ok: true, status: 'awaiting_old' });

		const row = takeFirst(
			await db
				.select({ email: users.email, pendingEmail: users.pendingEmail })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:newOnly'
		);
		expect(row.email).not.toBe(newEmail);
		expect(row.pendingEmail).toBe(newEmail);
	});

	it('does NOT apply the change when only the OLD address confirms', async () => {
		const db = getDb();
		const userId = await makeUser({ email: `old-only-${Date.now()}@example.com` });
		const newEmail = `old-only-target-${Date.now()}@example.com`;
		const { oldToken } = await request(userId, newEmail);

		const result = await confirmEmailChange(db, oldToken);
		expect(result).toMatchObject({ ok: true, status: 'awaiting_new' });

		const row = takeFirst(
			await db
				.select({ email: users.email })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:oldOnly'
		);
		expect(row.email).not.toBe(newEmail);
	});

	it('applies the change once BOTH addresses confirm and returns the F-01-003 contract', async () => {
		const db = getDb();
		const userId = await makeUser({
			email: `both-${Date.now()}@example.com`,
			name: 'Alice Owner',
			locale: 'de',
		});
		const oldEmail = await db
			.select({ email: users.email })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1)
			.then((r) => r[0]?.email ?? '');
		const newEmail = `both-target-${Date.now()}@example.com`;
		const { oldToken, newToken } = await request(userId, newEmail);

		const first = await confirmEmailChange(db, newToken);
		expect(first).toMatchObject({ ok: true, status: 'awaiting_old' });

		const second = await confirmEmailChange(db, oldToken);
		expect(second.ok).toBe(true);
		if (!second.ok || second.status !== 'completed') throw new Error('expected completed');
		expect(second.success).toBeDefined();
		expect(second.success?.newEmail).toBe(newEmail);
		expect(second.success?.previousEmail).toBe(oldEmail);
		expect(second.success?.userName).toBe('Alice Owner');
		expect(second.success?.locale).toBe('de');

		const updated = takeFirst(
			await db
				.select({ email: users.email, pendingEmail: users.pendingEmail })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:both'
		);
		expect(updated.email).toBe(newEmail);
		expect(updated.pendingEmail).toBeNull();
	});

	it('applies regardless of confirmation order (old first, then new)', async () => {
		const db = getDb();
		const userId = await makeUser({ email: `order-${Date.now()}@example.com` });
		const newEmail = `order-target-${Date.now()}@example.com`;
		const { oldToken, newToken } = await request(userId, newEmail);

		expect(await confirmEmailChange(db, oldToken)).toMatchObject({ status: 'awaiting_new' });
		const done = await confirmEmailChange(db, newToken);
		expect(done).toMatchObject({ ok: true, status: 'completed' });

		const updated = takeFirst(
			await db
				.select({ email: users.email })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:order'
		);
		expect(updated.email).toBe(newEmail);
	});

	it("falls back userName to 'there' when name is empty", async () => {
		const db = getDb();
		const userId = await makeUser({ email: `noname-${Date.now()}@example.com`, name: '' });
		const newEmail = `noname-new-${Date.now()}@example.com`;
		const { oldToken, newToken } = await request(userId, newEmail);
		await confirmEmailChange(db, newToken);
		const result = await confirmEmailChange(db, oldToken);
		if (!result.ok || result.status !== 'completed') throw new Error('expected completed');
		expect(result.success?.userName).toBe('there');
	});

	it('rejects an invalid token without leaking', async () => {
		const result = await confirmEmailChange(getDb(), 'not-a-valid-token-' + Date.now());
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error('expected failure');
		expect(result.error).toMatch(/Invalid or expired/i);
	});

	it('clears the request and rejects when the token has expired', async () => {
		const db = getDb();
		const userId = await makeUser({ email: `exp-${Date.now()}@example.com` });
		const newEmail = `exp-new-${Date.now()}@example.com`;
		const { newToken } = await request(userId, newEmail);

		await db
			.update(users)
			.set({ emailChangeTokenExpiresAt: new Date(Date.now() - 1000) })
			.where(eq(users.id, userId));

		const result = await confirmEmailChange(db, newToken);
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error('expected failure');
		expect(result.error).toMatch(/expired/i);

		const row = takeFirst(
			await db
				.select({ pendingEmail: users.pendingEmail })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:expired'
		);
		expect(row.pendingEmail).toBeNull();
	});

	it('rejects when the target email is taken before both confirmations complete', async () => {
		const db = getDb();
		const taker = await makeUser({ email: `taker-${Date.now()}@example.com` });
		const userId = await makeUser({ email: `victim-${Date.now()}@example.com` });
		const takenEmail = await db
			.select({ email: users.email })
			.from(users)
			.where(eq(users.id, taker))
			.limit(1)
			.then((r) => r[0]?.email ?? '');

		const freeEmail = `free-${Date.now()}@example.com`;
		const { oldToken, newToken } = await request(userId, freeEmail);
		await confirmEmailChange(db, newToken); // awaiting_old

		// Simulate the target being claimed between request and final confirm.
		await db.update(users).set({ pendingEmail: takenEmail }).where(eq(users.id, userId));

		const result = await confirmEmailChange(db, oldToken);
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error('expected failure');
		expect(result.error).toMatch(/already in use/i);

		const post = takeFirst(
			await db
				.select({ pendingEmail: users.pendingEmail, email: users.email })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:conflict'
		);
		expect(post.pendingEmail).toBeNull();
		expect(post.email).not.toBe(takenEmail);
	});

	it('A3-L-2: tokens are single-use — replay after completion is rejected', async () => {
		const db = getDb();
		const userId = await makeUser({ email: `su-${Date.now()}@example.com` });
		const newEmail = `su-new-${Date.now()}@example.com`;
		const { oldToken, newToken } = await request(userId, newEmail);

		await confirmEmailChange(db, newToken);
		const done = await confirmEmailChange(db, oldToken);
		expect(done).toMatchObject({ ok: true, status: 'completed' });

		// Tokens were cleared on apply — replaying either side now fails.
		expect((await confirmEmailChange(db, newToken)).ok).toBe(false);
		expect((await confirmEmailChange(db, oldToken)).ok).toBe(false);

		const after = takeFirst(
			await db
				.select({ email: users.email, newToken: users.emailChangeNewToken })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:singleUse'
		);
		expect(after.email).toBe(newEmail);
		expect(after.newToken).toBeNull();
	});

	it('reject-by-token aborts a pending change (no session needed)', async () => {
		const db = getDb();
		const userId = await makeUser({ email: `rej-${Date.now()}@example.com` });
		const oldEmail = await db
			.select({ email: users.email })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1)
			.then((r) => r[0]?.email ?? '');
		const { oldToken, newToken } = await request(userId, `rej-new-${Date.now()}@example.com`);

		const rejected = await cancelEmailChangeByToken(db, oldToken);
		expect(rejected.ok).toBe(true);

		// After reject, confirming the (now cleared) new token must not apply.
		expect((await confirmEmailChange(db, newToken)).ok).toBe(false);

		const row = takeFirst(
			await db
				.select({ email: users.email, pendingEmail: users.pendingEmail })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:reject'
		);
		expect(row.email).toBe(oldEmail);
		expect(row.pendingEmail).toBeNull();
	});

	describe('adminSetUserEmail — EC-3 recovery', () => {
		it('refuses a non-system-admin caller', async () => {
			const db = getDb();
			const target = await makeUser({ email: `rec-target-${Date.now()}@example.com` });
			const result = await adminSetUserEmail(db, {
				actorIsSystemAdmin: false,
				actorTeamId: teamId,
				targetUserId: target,
				newEmail: `rec-new-${Date.now()}@example.com`,
			});
			expect('error' in result).toBe(true);
		});

		it('sets the email directly for a system admin and returns the contract', async () => {
			const db = getDb();
			const target = await makeUser({
				email: `rec2-${Date.now()}@example.com`,
				name: 'Locked Out',
			});
			const newEmail = `rec2-new-${Date.now()}@example.com`;
			const result = await adminSetUserEmail(db, {
				actorIsSystemAdmin: true,
				actorTeamId: teamId,
				targetUserId: target,
				newEmail,
			});
			expect('error' in result).toBe(false);
			if ('error' in result) throw new Error('expected success');
			expect(result.newEmail).toBe(newEmail);
			expect(result.userName).toBe('Locked Out');

			const row = takeFirst(
				await db
					.select({ email: users.email })
					.from(users)
					.where(eq(users.id, target))
					.limit(1),
				'email-change:recoverySet'
			);
			expect(row.email).toBe(newEmail);
		});

		it('refuses when the new email is taken by another user', async () => {
			const db = getDb();
			const other = await makeUser({ email: `rec-other-${Date.now()}@example.com` });
			const otherEmail = await db
				.select({ email: users.email })
				.from(users)
				.where(eq(users.id, other))
				.limit(1)
				.then((r) => r[0]?.email ?? '');
			const target = await makeUser({ email: `rec3-${Date.now()}@example.com` });

			const result = await adminSetUserEmail(db, {
				actorIsSystemAdmin: true,
				actorTeamId: teamId,
				targetUserId: target,
				newEmail: otherEmail,
			});
			expect('error' in result).toBe(true);
		});

		// TA-03: tenant isolation — a system admin of team A must NOT be able to
		// rewrite the email of a user that belongs to team B. The actorTeamId scopes
		// the lookup; a cross-team target reads as "not found", never enumerable.
		it('refuses a target user from another team (cross-tenant)', async () => {
			const db = getDb();
			const foreign = await seedTestTeam('emailchange-foreign-' + Date.now(), db);
			const foreignTarget = takeFirst(
				await db
					.insert(users)
					.values({
						email: `foreign-${Date.now()}@example.com`,
						name: 'Foreign',
						teamId: foreign.team.id,
						role: 'member',
					})
					.returning(),
				'email-change:foreignTarget'
			).id;

			const result = await adminSetUserEmail(db, {
				actorIsSystemAdmin: true,
				actorTeamId: teamId, // admin acts within their OWN team
				targetUserId: foreignTarget, // but the target lives elsewhere
				newEmail: `foreign-new-${Date.now()}@example.com`,
			});
			expect('error' in result).toBe(true);

			// The foreign user's email is untouched.
			const row = takeFirst(
				await db
					.select({ email: users.email })
					.from(users)
					.where(eq(users.id, foreignTarget))
					.limit(1),
				'email-change:foreignUntouched'
			);
			expect(row.email).toMatch(/^foreign-\d+@example\.com$/);
		});

		it('refuses a no-op set to the user’s current email', async () => {
			const db = getDb();
			const email = `rec-same-${Date.now()}@example.com`;
			const target = await makeUser({ email });
			const result = await adminSetUserEmail(db, {
				actorIsSystemAdmin: true,
				actorTeamId: teamId,
				targetUserId: target,
				newEmail: email,
			});
			expect('error' in result).toBe(true);
		});
	});
});
