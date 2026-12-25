import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { getGroupMaintenanceValues, MAINTENANCE_GROUP_MIN_MEMBERS } from './maintenance-groups';
import { listMaintenanceDocuments, type MaintenanceViewer } from './maintenance-overview';
import { createDocument } from './documents';
import { createCollection } from './collections';
import { collections, documents, groupMemberships, groups, teams, users } from '../db/schema';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';

const DAY_MS = 86_400_000;
const NOW = new Date('2026-12-25T10:00:00Z');
const HORIZON_DAYS = 100;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

function nth(ids: string[], index: number): string {
	const id = ids[index];
	if (id === undefined) throw new Error(`No id at position ${index}`);
	return id;
}

describe('maintenance values of groups', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let adminId: string;
	let collectionId: string;

	beforeEach(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('groups-' + crypto.randomUUID(), db);
		teamId = team.id;
		adminId = user.id;
		await db
			.update(teams)
			.set({ maintenanceHorizonDays: HORIZON_DAYS })
			.where(eq(teams.id, teamId));
		collectionId = (await createCollection(db, { name: 'Alpha', teamId, createdById: adminId }))
			.id;
	});

	async function member(name: string, inTeam: string = teamId): Promise<string> {
		const row = takeFirst(
			await getDb()
				.insert(users)
				.values({
					email: `${name}-${crypto.randomUUID()}@example.com`,
					name,
					teamId: inTeam,
				})
				.returning()
		);
		return row.id;
	}

	async function group(
		name: string,
		memberIds: string[],
		opts: { isSystem?: boolean } = {}
	): Promise<string> {
		const db = getDb();
		const row = takeFirst(
			await db
				.insert(groups)
				.values({ teamId, name, isSystem: opts.isSystem ?? false })
				.returning()
		);
		if (memberIds.length > 0) {
			await db
				.insert(groupMemberships)
				.values(memberIds.map((userId) => ({ groupId: row.id, userId })));
		}
		return row.id;
	}

	async function members(count: number, prefix: string): Promise<string[]> {
		const ids: string[] = [];
		for (let i = 0; i < count; i += 1) ids.push(await member(`${prefix}${i}`));
		return ids;
	}

	async function documentAged(
		ageDays: number,
		createdById: string,
		inCollection: string | null = collectionId
	): Promise<string> {
		const db = getDb();
		const created = await createDocument(db, {
			teamId,
			createdById,
			collectionId: inCollection,
			title: `Aged ${ageDays}`,
		});
		await db
			.update(documents)
			.set({ verifiedAt: daysAgo(ageDays) })
			.where(eq(documents.id, created.id));
		return created.id;
	}

	const holder = (): MaintenanceViewer => ({
		userId: adminId,
		teamId,
		isSystemAdmin: true,
		seesTeam: true,
	});

	describe('getGroupMaintenanceValues', () => {
		it('should average a group over the documents its members are responsible for', async () => {
			const ids = await members(MAINTENANCE_GROUP_MIN_MEMBERS, 'eng');
			const outsider = await member('outsider');
			await group('Engineering', ids);
			await documentAged(10, nth(ids, 0)); // 100
			await documentAged(150, nth(ids, 1)); // 50
			await documentAged(250, nth(ids, 1)); // 0
			await documentAged(250, outsider); // not a member

			const values = await getGroupMaintenanceValues(getDb(), holder(), NOW);

			expect(values).toHaveLength(1);
			expect(values[0]).toMatchObject({
				name: 'Engineering',
				memberCount: MAINTENANCE_GROUP_MIN_MEMBERS,
				score: 50,
				counts: { current: 1, overdue: 1, stale: 1, unrated: 0 },
			});
		});

		it('should give no value to a group below the minimum size', async () => {
			const ids = await members(MAINTENANCE_GROUP_MIN_MEMBERS - 1, 'small');
			await group('Small', ids);
			await documentAged(250, nth(ids, 0));

			expect(await getGroupMaintenanceValues(getDb(), holder(), NOW)).toEqual([]);
		});

		it('should not count members of another team towards the minimum size', async () => {
			const other = await seedTestTeam('groups-other-' + crypto.randomUUID(), getDb());
			const ids = await members(MAINTENANCE_GROUP_MIN_MEMBERS - 1, 'mixed');
			await group('Mixed', [...ids, await member('foreign', other.team.id)]);

			expect(await getGroupMaintenanceValues(getDb(), holder(), NOW)).toEqual([]);
		});

		it('should leave out system groups', async () => {
			const ids = await members(MAINTENANCE_GROUP_MIN_MEMBERS, 'role');
			await group('Role', ids, { isSystem: true });

			expect(await getGroupMaintenanceValues(getDb(), holder(), NOW)).toEqual([]);
		});

		it('should show nothing without the capability', async () => {
			const ids = await members(MAINTENANCE_GROUP_MIN_MEMBERS, 'eng');
			await group('Engineering', ids);
			const viewer: MaintenanceViewer = {
				userId: nth(ids, 0),
				teamId,
				isSystemAdmin: false,
				seesTeam: false,
			};

			expect(await getGroupMaintenanceValues(getDb(), viewer, NOW)).toEqual([]);
		});

		it('should show a group without documents without a value', async () => {
			await group('Empty', await members(MAINTENANCE_GROUP_MIN_MEMBERS, 'empty'));

			const values = await getGroupMaintenanceValues(getDb(), holder(), NOW);

			expect(values[0]).toMatchObject({
				score: null,
				counts: { current: 0, overdue: 0, stale: 0, unrated: 0 },
			});
		});

		it('should count exempt documents as not rated and leave archived ones out', async () => {
			const db = getDb();
			const ids = await members(MAINTENANCE_GROUP_MIN_MEMBERS, 'eng');
			await group('Engineering', ids);
			const exempt = (
				await createCollection(db, { name: 'Notes', teamId, createdById: adminId })
			).id;
			await db
				.update(collections)
				.set({ maintenanceExempt: true })
				.where(eq(collections.id, exempt));
			await documentAged(250, nth(ids, 0), exempt);
			await documentAged(10, nth(ids, 0));
			const archived = await documentAged(250, nth(ids, 0));
			await db.update(documents).set({ archivedAt: NOW }).where(eq(documents.id, archived));

			const values = await getGroupMaintenanceValues(db, holder(), NOW);

			expect(values[0]).toMatchObject({
				score: 100,
				counts: { current: 1, overdue: 0, stale: 0, unrated: 1 },
			});
		});
	});

	describe('listMaintenanceDocuments with a group', () => {
		it('should list only documents whose responsible person is a member', async () => {
			const ids = await members(MAINTENANCE_GROUP_MIN_MEMBERS, 'eng');
			const outsider = await member('outsider');
			const groupId = await group('Engineering', ids);
			const mine = await documentAged(250, nth(ids, 0));
			await documentAged(250, outsider);

			const list = await listMaintenanceDocuments(getDb(), holder(), NOW, { groupId });

			expect(list.items.map((item) => item.id)).toEqual([mine]);
		});

		it('should return nothing for a group below the minimum size', async () => {
			const ids = await members(MAINTENANCE_GROUP_MIN_MEMBERS - 1, 'small');
			const groupId = await group('Small', ids);
			await documentAged(250, nth(ids, 0));

			const list = await listMaintenanceDocuments(getDb(), holder(), NOW, { groupId });

			expect(list).toEqual({ items: [], hasMore: false, owners: [] });
		});

		it('should return nothing for a group of another team', async () => {
			const other = await seedTestTeam('groups-other-' + crypto.randomUUID(), getDb());
			const foreign = takeFirst(
				await getDb()
					.insert(groups)
					.values({ teamId: other.team.id, name: 'Foreign' })
					.returning()
			);
			await documentAged(250, adminId);

			const list = await listMaintenanceDocuments(getDb(), holder(), NOW, {
				groupId: foreign.id,
			});

			expect(list.items).toEqual([]);
		});
	});
});
