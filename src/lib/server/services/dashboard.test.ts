import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { getTeamDashboardStats } from './dashboard';
import { createDocument } from './documents';
import { createCollection } from './collections';
import { documents } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';

describe('getTeamDashboardStats (A3-M-38)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('dash-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;

		const col = await createCollection(db, { name: 'Dash', teamId, createdById: userId });
		const d1 = await createDocument(db, {
			title: 'D1',
			teamId,
			collectionId: col.id,
			createdById: userId,
		});
		await createDocument(db, {
			title: 'D2',
			teamId,
			collectionId: col.id,
			createdById: userId,
		});
		// A trashed doc must NOT be counted.
		await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, d1.id));
	});

	it('counts team-scoped users / live documents / collections', async () => {
		const db = getDb();
		const stats = await getTeamDashboardStats(db, teamId);
		expect(stats.users).toBeGreaterThanOrEqual(1);
		expect(stats.documents).toBe(1); // D2 only — D1 is trashed
		expect(stats.collections).toBe(1);
	});

	it('newUsersLast30Days respects the injectable now', async () => {
		const db = getDb();
		// A "now" far in the future → the seed user is older than 30 days → 0.
		const future = Date.now() + 60 * 24 * 60 * 60 * 1000;
		const stats = await getTeamDashboardStats(db, teamId, future);
		expect(stats.newUsersLast30Days).toBe(0);

		// Default now → the just-seeded user is within the window.
		const fresh = await getTeamDashboardStats(db, teamId);
		expect(fresh.newUsersLast30Days).toBeGreaterThanOrEqual(1);
	});

	it('isolates by team (a foreign team sees none of these rows)', async () => {
		const db = getDb();
		const other = await seedTestTeam('dash-other-' + Date.now(), db);
		const stats = await getTeamDashboardStats(db, other.team.id);
		expect(stats.documents).toBe(0);
		expect(stats.collections).toBe(0);
	});
});
