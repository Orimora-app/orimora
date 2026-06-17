/**
 * F-06-006 — race-condition regression for `acceptInvitation` /
 * `acceptInvitationBySignedLink`.
 *
 * Pre-fix: the two functions did a separate SELECT (verifyInviteToken) +
 * UPDATE, leaving a TOCTOU window where concurrent callers could both pass
 * the validity check and each create / re-assign the accepting user.
 *
 * Post-fix: the status flip 'pending' → 'accepted' is a single
 * `UPDATE … WHERE status='pending' … RETURNING` inside a transaction, making
 * it an atomic claim. Postgres holds a row-level lock during the UPDATE so
 * exactly ONE concurrent caller gets rows back — all others get an empty
 * result and return null.
 *
 * Uses Mode B (shared pool) — see src/tests/helpers/db.ts — because the
 * race requires multiple real, independent Postgres connections.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
	acceptInvitation,
	acceptInvitationBySignedLink,
	createInvitation,
	signInvitationId,
} from './invitations';
import { getSharedTestDb, seedTestTeam, cleanupTeam, closeTestDb } from '../../../tests/helpers/db';
import { bootstrapTeamGroups } from '../setup/bootstrapSystemGroups';

describe('acceptInvitation — F-06-006 race-condition regression', () => {
	let teamId: string;
	let inviterUserId: string;

	beforeAll(async () => {
		const db = getSharedTestDb();
		const { team, user } = await seedTestTeam('inv-race-' + Date.now(), db);
		teamId = team.id;
		inviterUserId = user.id;
		await bootstrapTeamGroups(db, teamId);
	});

	afterAll(async () => {
		if (teamId) await cleanupTeam(teamId);
		await closeTestDb();
	});

	it('exactly ONE of N concurrent accepts for the same token succeeds', async () => {
		const db = getSharedTestDb();
		const email = `race-token-${Date.now()}@example.com`;
		const { token } = await createInvitation(db, teamId, inviterUserId, email);

		const concurrency = 10;
		const results = await Promise.all(
			Array.from({ length: concurrency }, () => acceptInvitation(db, token))
		);

		const successes = results.filter((r) => r !== null);
		const failures = results.filter((r) => r === null);

		expect(successes).toHaveLength(1);
		expect(failures).toHaveLength(concurrency - 1);
	});

	it('a second sequential accept after the first SUCCESS returns null (no replay)', async () => {
		const db = getSharedTestDb();
		const email = `race-seq-${Date.now()}@example.com`;
		const { token } = await createInvitation(db, teamId, inviterUserId, email);

		const first = await acceptInvitation(db, token);
		expect(first).not.toBeNull();

		const second = await acceptInvitation(db, token);
		expect(second).toBeNull();

		const third = await acceptInvitation(db, token);
		expect(third).toBeNull();
	});

	it('returns null for a bogus token without leaking information', async () => {
		const db = getSharedTestDb();
		const result = await acceptInvitation(db, 'a'.repeat(64));
		expect(result).toBeNull();
	});
});

describe('acceptInvitationBySignedLink — F-06-006 race-condition regression', () => {
	let teamId2: string;
	let inviterUserId2: string;

	beforeAll(async () => {
		const db = getSharedTestDb();
		const { team, user } = await seedTestTeam('inv-race-sig-' + Date.now(), db);
		teamId2 = team.id;
		inviterUserId2 = user.id;
		await bootstrapTeamGroups(db, teamId2);
	});

	afterAll(async () => {
		if (teamId2) await cleanupTeam(teamId2);
	});

	it('exactly ONE of N concurrent signed-link accepts succeeds', async () => {
		const db = getSharedTestDb();
		const email = `race-sig-${Date.now()}@example.com`;
		const { id: invitationId } = await createInvitation(db, teamId2, inviterUserId2, email);
		const sig = signInvitationId(invitationId);

		const concurrency = 10;
		const results = await Promise.all(
			Array.from({ length: concurrency }, () =>
				acceptInvitationBySignedLink(db, invitationId, sig)
			)
		);

		const successes = results.filter((r) => r !== null);
		const failures = results.filter((r) => r === null);

		expect(successes).toHaveLength(1);
		expect(failures).toHaveLength(concurrency - 1);
	});

	it('rejects an invalid signature before touching the DB', async () => {
		const db = getSharedTestDb();
		const email = `race-badsig-${Date.now()}@example.com`;
		const { id: invitationId } = await createInvitation(db, teamId2, inviterUserId2, email);
		const wrongSig = '0'.repeat(64);

		const result = await acceptInvitationBySignedLink(db, invitationId, wrongSig);
		expect(result).toBeNull();

		// Invitation must still be claimable after the failed attempt.
		const validSig = signInvitationId(invitationId);
		const retry = await acceptInvitationBySignedLink(db, invitationId, validSig);
		expect(retry).not.toBeNull();
	});
});
