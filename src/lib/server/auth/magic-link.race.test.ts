/**
 * Race-condition regression for `verifyMagicLink` (closes F-01-009 P1).
 *
 * Pre-fix: `verifyMagicLink` did a SELECT for an unused, unexpired token
 * followed by a separate UPDATE to mark it as used. Two concurrent
 * verify-requests could both pass the SELECT, both proceed past the
 * "is this still valid?" check, and both end up authenticated. With LAN
 * sub-millisecond latency the window between SELECT and UPDATE is real
 * — and corporate "link previewer" bots that pre-fetch every URL in an
 * email reliably trigger the race in practice.
 *
 * Post-fix: a single `UPDATE … WHERE usedAt IS NULL … RETURNING` makes
 * mark-as-used and visibility-check atomic at the SQL level. Postgres
 * holds a row lock during the update — only the FIRST concurrent
 * statement gets a row back, all others get an empty result and return
 * null.
 *
 * This test fires N concurrent `verifyMagicLink` calls against the same
 * token via `Promise.all` and asserts EXACTLY ONE returns a result.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { createMagicLink, verifyMagicLink } from './magic-link';
import { magicLinkTokens } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, cleanupTeam, closeTestDb, getTestDb } from '../../../tests/helpers/db';

describe('verifyMagicLink — F-01-009 race-condition regression', () => {
	let teamId: string;
	let testEmail: string;

	beforeAll(async () => {
		const seed = await seedTestTeam('magic-race-' + Date.now());
		teamId = seed.team.id;
		testEmail = `race-${Date.now()}@example.com`;
	});

	afterAll(async () => {
		const db = getTestDb();
		await db.delete(magicLinkTokens).where(eq(magicLinkTokens.email, testEmail));
		if (teamId) await cleanupTeam(teamId);
		await closeTestDb();
	});

	it('exactly ONE of N concurrent verify-requests for the same token succeeds', async () => {
		const db = getTestDb();
		const token = await createMagicLink(db, testEmail);

		const concurrency = 10;
		const results = await Promise.all(
			Array.from({ length: concurrency }, () => verifyMagicLink(db, token))
		);

		const successes = results.filter((r) => r !== null);
		const failures = results.filter((r) => r === null);

		expect(successes).toHaveLength(1);
		expect(failures).toHaveLength(concurrency - 1);

		expect(successes[0]?.email).toBe(testEmail);
	});

	it('a second sequential verify-request after the first SUCCESS returns null (no replay)', async () => {
		const db = getTestDb();
		const sequentialEmail = `seq-${Date.now()}@example.com`;
		const token = await createMagicLink(db, sequentialEmail);

		const first = await verifyMagicLink(db, token);
		expect(first).not.toBeNull();
		expect(first?.email).toBe(sequentialEmail);

		const second = await verifyMagicLink(db, token);
		expect(second).toBeNull();

		const third = await verifyMagicLink(db, token);
		expect(third).toBeNull();

		await db.delete(magicLinkTokens).where(eq(magicLinkTokens.email, sequentialEmail));
	});

	it('returns null for a non-existent token without leaking distinguishable error info', async () => {
		const db = getTestDb();
		const result = await verifyMagicLink(db, 'a'.repeat(64));
		expect(result).toBeNull();
	});

	it('returns null for an expired token even if usedAt is still null', async () => {
		const db = getTestDb();
		const expiredEmail = `expired-${Date.now()}@example.com`;
		const token = await createMagicLink(db, expiredEmail);

		await db
			.update(magicLinkTokens)
			.set({ expiresAt: new Date(Date.now() - 60_000) })
			.where(eq(magicLinkTokens.email, expiredEmail));

		const result = await verifyMagicLink(db, token);
		expect(result).toBeNull();

		const [row] = await db
			.select({ usedAt: magicLinkTokens.usedAt })
			.from(magicLinkTokens)
			.where(eq(magicLinkTokens.email, expiredEmail))
			.limit(1);
		expect(row?.usedAt).toBeNull();

		await db.delete(magicLinkTokens).where(eq(magicLinkTokens.email, expiredEmail));
	});
});
