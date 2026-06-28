import { sql, eq } from 'drizzle-orm';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import {
	updateTeam,
	getTeamEmailBranding,
	deleteTeam,
	updateTeamPreferences,
	getHistoryVersionsKept,
	DEFAULT_HISTORY_VERSIONS_KEPT,
	MIN_HISTORY_VERSIONS_KEPT,
	MAX_HISTORY_VERSIONS_KEPT,
} from './teams';
import { createCollection } from './collections';
import { attachments, collections, sessions, teams, users } from '$lib/server/db/schema';
import * as storageModule from './storage';
import type { StorageAdapter } from './storage';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import type { DbOrTx } from '$lib/server/db';

/** Ensures Phase-3 workspace columns exist (idempotent) when migrations are ahead of drizzle-kit journal. */
async function ensureWorkspaceColumns(db: DbOrTx): Promise<void> {
	await db.execute(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS default_collection_id uuid`);
	await db.execute(
		sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS preferences jsonb NOT NULL DEFAULT '{}'::jsonb`
	);
}

describe('Teams service (integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const db = getDb();
		await ensureWorkspaceColumns(db);
		const { team, user } = await seedTestTeam(`teams-${Date.now()}`, db);
		teamId = team.id;
		userId = user.id;
	});

	it('updateTeam sets defaultCollectionId for an active collection', async () => {
		const db = getDb();
		const col = await createCollection(db, {
			teamId,
			name: 'Default col',
			createdById: userId,
		});
		const updated = await updateTeam(db, teamId, { defaultCollectionId: col.id });
		expect(updated?.defaultCollectionId).toBe(col.id);
	});

	it('updateTeam returns null for unknown defaultCollectionId', async () => {
		const db = getDb();
		const out = await updateTeam(db, teamId, {
			defaultCollectionId: '00000000-0000-4000-8000-000000000099',
		});
		expect(out).toBeNull();
	});

	describe('getTeamEmailBranding (F-20-007)', () => {
		it('returns the team name + brandColor/logoUrl from preferences', async () => {
			const db = getDb();
			const { team } = await seedTestTeam(`brand-${Date.now()}`, db);
			await db
				.update(teams)
				.set({ preferences: { brandColor: '#ff0000', logoUrl: 'https://x/logo.png' } })
				.where(eq(teams.id, team.id));

			const branding = await getTeamEmailBranding(db, team.id);
			expect(branding.teamName).toBe(team.name);
			expect(branding.brandColor).toBe('#ff0000');
			expect(branding.logoUrl).toBe('https://x/logo.png');
		});

		it('defaults branding to null when preferences are empty', async () => {
			const db = getDb();
			const { team } = await seedTestTeam(`nobrand-${Date.now()}`, db);
			const branding = await getTeamEmailBranding(db, team.id);
			expect(branding.teamName).toBe(team.name);
			expect(branding.brandColor).toBeNull();
			expect(branding.logoUrl).toBeNull();
		});
	});

	describe('deleteTeam (D-3/D-5/D-6)', () => {
		it('drops the team, detaches members, cascades content and revokes sessions', async () => {
			const db = getDb();
			const suffix = `del-${Date.now()}`;
			const { team, user } = await seedTestTeam(suffix, db);

			// A second member, so we cover detaching/session-revoking more than one user.
			const [member2] = await db
				.insert(users)
				.values({
					email: `member2-${suffix}@example.com`,
					name: 'Second Member',
					teamId: team.id,
					isSystemAdmin: false,
				})
				.returning({ id: users.id });
			if (!member2) throw new Error('failed to seed second member');

			const col = await createCollection(db, {
				teamId: team.id,
				name: 'Doomed collection',
				createdById: user.id,
			});

			const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
			await db.insert(sessions).values([
				{ id: `sess-${suffix}-1`, userId: user.id, expiresAt },
				{ id: `sess-${suffix}-2`, userId: member2.id, expiresAt },
			]);

			const deleted = await deleteTeam(db, team.id);
			expect(deleted).toBe(true);

			// Team row gone.
			const teamRows = await db
				.select({ id: teams.id })
				.from(teams)
				.where(eq(teams.id, team.id));
			expect(teamRows).toHaveLength(0);

			// Members survive but are detached (not deleted) so they can join/create a new workspace.
			const owner = await db
				.select({ teamId: users.teamId })
				.from(users)
				.where(eq(users.id, user.id));
			expect(owner).toHaveLength(1);
			expect(owner[0]?.teamId).toBeNull();

			// Collections cascade away with the team.
			const colRows = await db
				.select({ id: collections.id })
				.from(collections)
				.where(eq(collections.id, col.id));
			expect(colRows).toHaveLength(0);

			// Every member's sessions are revoked (sessions are user-scoped, no team cascade).
			const ownerSessions = await db
				.select({ id: sessions.id })
				.from(sessions)
				.where(eq(sessions.userId, user.id));
			const member2Sessions = await db
				.select({ id: sessions.id })
				.from(sessions)
				.where(eq(sessions.userId, member2.id));
			expect(ownerSessions).toHaveLength(0);
			expect(member2Sessions).toHaveLength(0);
		});

		it('returns false for an unknown team id', async () => {
			const db = getDb();
			const deleted = await deleteTeam(db, '00000000-0000-4000-8000-0000000000ff');
			expect(deleted).toBe(false);
		});

		it("deletes the team's attachment files and logo from storage (orphan-leak fix)", async () => {
			const db = getDb();
			const suffix = `del-storage-${Date.now()}`;
			const { team, user } = await seedTestTeam(suffix, db);

			await db
				.update(teams)
				.set({ preferences: { logoUrl: '/logos/teamlogo.png' } })
				.where(eq(teams.id, team.id));

			await db.insert(attachments).values([
				{
					teamId: team.id,
					documentId: null,
					createdById: user.id,
					name: 'a.png',
					url: `/uploads/attachments/${team.id}/a.png`,
					contentType: 'image/png',
					size: 1,
				},
				{
					teamId: team.id,
					documentId: null,
					createdById: user.id,
					name: 'b.png',
					url: `/uploads/attachments/${team.id}/b.png`,
					contentType: 'image/png',
					size: 1,
				},
			]);

			const deletedKeys: string[] = [];
			const spy = vi.spyOn(storageModule, 'getStorage').mockReturnValue({
				delete: async (key: string) => {
					deletedKeys.push(key);
				},
			} as unknown as StorageAdapter);

			try {
				const deleted = await deleteTeam(db, team.id);
				expect(deleted).toBe(true);
			} finally {
				spy.mockRestore();
			}

			// Both attachment files and the team logo are unlinked — no leak.
			expect(deletedKeys.sort()).toEqual(
				[
					`attachments/${team.id}/a.png`,
					`attachments/${team.id}/b.png`,
					'logos/teamlogo.png',
				].sort()
			);
		});

		it('still deletes the team when a storage unlink fails (best-effort)', async () => {
			const db = getDb();
			const suffix = `del-storage-fail-${Date.now()}`;
			const { team, user } = await seedTestTeam(suffix, db);

			await db.insert(attachments).values({
				teamId: team.id,
				documentId: null,
				createdById: user.id,
				name: 'a.png',
				url: `/uploads/attachments/${team.id}/a.png`,
				contentType: 'image/png',
				size: 1,
			});

			const spy = vi.spyOn(storageModule, 'getStorage').mockReturnValue({
				delete: async () => {
					throw new Error('disk gone');
				},
			} as unknown as StorageAdapter);

			try {
				const deleted = await deleteTeam(db, team.id);
				expect(deleted).toBe(true);
			} finally {
				spy.mockRestore();
			}

			// The team row is gone even though the file could not be removed.
			const teamRows = await db
				.select({ id: teams.id })
				.from(teams)
				.where(eq(teams.id, team.id));
			expect(teamRows).toHaveLength(0);
		});
	});
});

describe('updateTeamPreferences (route-layer write moved into the service)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team } = await seedTestTeam('teamprefs-' + Date.now(), db);
		teamId = team.id;
	});

	it('merges a partial patch into existing preferences (read-merge-write)', async () => {
		const db = getDb();
		await updateTeamPreferences(db, teamId, { defaultDocWidth: 'wide' });
		const merged = await updateTeamPreferences(db, teamId, { defaultLanguage: 'de' });
		expect(merged).toMatchObject({ defaultDocWidth: 'wide', defaultLanguage: 'de' });
	});

	it('returns null for a non-existent team', async () => {
		const db = getDb();
		const res = await updateTeamPreferences(db, '00000000-0000-4000-8000-0000000000ee', {
			defaultLanguage: 'en',
		});
		expect(res).toBeNull();
	});
});

describe('getHistoryVersionsKept (history retention preference)', () => {
	it('returns the default when unset', () => {
		expect(getHistoryVersionsKept({})).toBe(DEFAULT_HISTORY_VERSIONS_KEPT);
	});

	it('returns the configured value within bounds', () => {
		expect(getHistoryVersionsKept({ historyVersionsKept: 30 })).toBe(30);
	});

	it('clamps a value below the minimum up to the minimum', () => {
		expect(getHistoryVersionsKept({ historyVersionsKept: 1 })).toBe(MIN_HISTORY_VERSIONS_KEPT);
	});

	it('clamps a value above the maximum down to the maximum', () => {
		expect(getHistoryVersionsKept({ historyVersionsKept: 99999 })).toBe(
			MAX_HISTORY_VERSIONS_KEPT
		);
	});

	it('truncates a fractional value', () => {
		expect(getHistoryVersionsKept({ historyVersionsKept: 42.9 })).toBe(42);
	});
});
