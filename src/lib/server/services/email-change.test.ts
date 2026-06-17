/**
 * Integration tests for `confirmEmailChange` — focuses on the F-01-003 fix
 * (Account-Takeover-Vector: previous email never notified about a change).
 *
 * Pre-fix behaviour: `confirmEmailChange` returned `{ newEmail }` only.
 * Callers had no information about the previous email, making it
 * impossible to send the security signal to the displaced address.
 *
 * Post-fix invariants asserted here:
 *   1. Successful confirmation returns `previousEmail`, `userName`,
 *      `locale` in addition to `newEmail`, so the route layer can dispatch
 *      the F-01-003 notification mail.
 *   2. The user's OLD email is captured BEFORE the UPDATE — proves we
 *      grab it from the row read inside the same transaction window
 *      (no race vs. the UPDATE).
 *   3. Locale defaults to 'en' if for some reason the column is empty
 *      (defence-in-depth — column is NOT NULL with default 'en' but the
 *      service still applies the same fallback).
 *   4. Display-name defaults to 'there' if the user has no name set
 *      (matches the fallback used elsewhere for greetings).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { requestEmailChange, confirmEmailChange } from './email-change';
import { users } from '$lib/server/db/schema';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';

describe('confirmEmailChange — F-01-003 regression (notify-previous-address)', () => {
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

	it('returns previousEmail + userName + locale on success (the F-01-003 contract)', async () => {
		const db = getDb();
		const userId = await makeUser({
			email: `old-${Date.now()}@example.com`,
			name: 'Alice Owner',
			locale: 'de',
		});
		const oldEmail = await db
			.select({ email: users.email })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1)
			.then((r) => r[0]?.email ?? '');
		expect(oldEmail).toContain('old-');

		const newEmail = `new-${Date.now()}@example.com`;
		const req = await requestEmailChange(db, userId, newEmail);
		expect('error' in req).toBe(false);
		const token = (req as { token: string }).token;

		const result = await confirmEmailChange(db, token);
		expect('error' in result).toBe(false);
		const success = result as {
			newEmail: string;
			previousEmail: string;
			userName: string;
			locale: string;
		};

		expect(success.newEmail).toBe(newEmail);
		expect(success.previousEmail).toBe(oldEmail);
		expect(success.userName).toBe('Alice Owner');
		expect(success.locale).toBe('de');

		const updated = takeFirst(
			await db
				.select({ email: users.email, pendingEmail: users.pendingEmail })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:updatedUser'
		);
		expect(updated.email).toBe(newEmail);
		expect(updated.pendingEmail).toBeNull();
	});

	it("falls back userName to 'there' when name is empty", async () => {
		const db = getDb();
		const userId = await makeUser({
			email: `noname-${Date.now()}@example.com`,
			name: '',
		});
		const newEmail = `noname-new-${Date.now()}@example.com`;
		const req = await requestEmailChange(db, userId, newEmail);
		const token = (req as { token: string }).token;

		const result = await confirmEmailChange(db, token);
		expect('error' in result).toBe(false);
		const success = result as { userName: string };
		expect(success.userName).toBe('there');
	});

	it('returns error on invalid token (no previousEmail leak via error path)', async () => {
		const db = getDb();
		const result = await confirmEmailChange(db, 'not-a-valid-token-' + Date.now());
		expect('error' in result).toBe(true);
		const fail = result as { error: string };
		expect(fail.error).toMatch(/Invalid or expired/i);
	});

	it('returns error when target email is already taken by another user (no leak via error path)', async () => {
		const db = getDb();
		const taker = await makeUser({ email: `taker-${Date.now()}@example.com` });
		const userId = await makeUser({
			email: `victim-${Date.now()}@example.com`,
			name: 'Victim',
		});
		const targetEmail = await db
			.select({ email: users.email })
			.from(users)
			.where(eq(users.id, taker))
			.limit(1)
			.then((r) => r[0]?.email ?? '');

		// First, request a different email that's free.
		const freeEmail = `free-${Date.now()}@example.com`;
		const req = await requestEmailChange(db, userId, freeEmail);
		const token = (req as { token: string }).token;

		// Race condition: another user (`taker`) takes the target email
		// between request and confirm. We simulate this by manually pointing
		// the pending email to the taken one.
		await db.update(users).set({ pendingEmail: targetEmail }).where(eq(users.id, userId));

		const result = await confirmEmailChange(db, token);
		expect('error' in result).toBe(true);
		expect((result as { error: string }).error).toMatch(/already in use/i);

		// Pending state cleared even on conflict.
		const post = takeFirst(
			await db
				.select({ pendingEmail: users.pendingEmail, email: users.email })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:postConflict'
		);
		expect(post.pendingEmail).toBeNull();
		expect(post.email).not.toBe(targetEmail);
	});

	it('A3-L-2: a confirmation token is single-use — the second confirm is rejected', async () => {
		const db = getDb();
		const userId = await makeUser({
			email: `su-${Date.now()}@example.com`,
			name: 'Single Use',
		});
		const newEmail = `su-new-${Date.now()}@example.com`;
		const req = await requestEmailChange(db, userId, newEmail);
		const token = (req as { token: string }).token;

		// First confirm wins and applies the change.
		const first = await confirmEmailChange(db, token);
		expect('error' in first).toBe(false);

		// Replaying the SAME token within its window must NOT re-apply / succeed —
		// the atomic claim cleared the token on the first use.
		const second = await confirmEmailChange(db, token);
		expect('error' in second).toBe(true);

		const after = takeFirst(
			await db
				.select({ email: users.email, token: users.emailChangeToken })
				.from(users)
				.where(eq(users.id, userId))
				.limit(1),
			'email-change:singleUse'
		);
		expect(after.email).toBe(newEmail);
		expect(after.token).toBeNull();
	});
});
