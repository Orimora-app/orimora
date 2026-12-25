import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import {
	canViewMaintenanceOverview,
	getMaintenanceOverview,
	listMaintenanceDocuments,
	MAINTENANCE_LIST_LIMIT,
	type MaintenanceViewer,
} from './maintenance-overview';
import { archiveDocument, createDocument } from './documents';
import { createCollection } from './collections';
import { collectionPermissions, collections, documents, teams, users } from '../db/schema';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';

const DAY_MS = 86_400_000;
const NOW = new Date('2026-12-25T10:00:00Z');
const HORIZON_DAYS = 100;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

describe('maintenance overview', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let adminId: string;
	let collectionId: string;

	beforeEach(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('overview-' + crypto.randomUUID(), db);
		teamId = team.id;
		adminId = user.id;
		await db
			.update(teams)
			.set({ maintenanceHorizonDays: HORIZON_DAYS })
			.where(eq(teams.id, teamId));
		collectionId = (await createCollection(db, { name: 'Alpha', teamId, createdById: adminId }))
			.id;
	});

	async function member(name: string): Promise<string> {
		const row = takeFirst(
			await getDb()
				.insert(users)
				.values({ email: `${name}-${crypto.randomUUID()}@example.com`, name, teamId })
				.returning()
		);
		return row.id;
	}

	async function documentAged(
		ageDays: number,
		opts: { createdById?: string; collectionId?: string | null; teamId?: string } = {}
	): Promise<string> {
		const db = getDb();
		const created = await createDocument(db, {
			teamId: opts.teamId ?? teamId,
			createdById: opts.createdById ?? adminId,
			collectionId: opts.collectionId === undefined ? collectionId : opts.collectionId,
			title: `Aged ${ageDays}`,
		});
		await db
			.update(documents)
			.set({ verifiedAt: daysAgo(ageDays) })
			.where(eq(documents.id, created.id));
		return created.id;
	}

	async function restrictedCollection(name: string): Promise<string> {
		const db = getDb();
		const col = await createCollection(db, { name, teamId, createdById: adminId });
		await db.update(collections).set({ isRestricted: true }).where(eq(collections.id, col.id));
		return col.id;
	}

	const systemAdmin = (): MaintenanceViewer => ({
		userId: adminId,
		teamId,
		isSystemAdmin: true,
		seesTeam: true,
	});
	const viewer = (userId: string, seesTeam: boolean): MaintenanceViewer => ({
		userId,
		teamId,
		isSystemAdmin: false,
		seesTeam,
	});

	describe('getMaintenanceOverview', () => {
		it('should average the team and each collection over their rated documents', async () => {
			const beta = (
				await createCollection(getDb(), { name: 'Beta', teamId, createdById: adminId })
			).id;
			await documentAged(10); // Alpha: 100
			await documentAged(150); // Alpha: 50
			await documentAged(250, { collectionId: beta }); // Beta: 0
			await documentAged(10, { collectionId: null }); // team only: 100

			const overview = await getMaintenanceOverview(getDb(), systemAdmin(), NOW);

			expect(overview?.team).toEqual({
				score: 63,
				counts: { current: 2, overdue: 1, stale: 1, unrated: 0 },
			});
			const byName = new Map(overview?.collections.map((c) => [c.name, c]));
			expect(byName.get('Alpha')?.score).toBe(75);
			expect(byName.get('Alpha')?.counts).toEqual({
				current: 1,
				overdue: 1,
				stale: 0,
				unrated: 0,
			});
			expect(byName.get('Beta')?.score).toBe(0);
		});

		it('should count an exempt collection as not rated and leave archived documents out', async () => {
			const db = getDb();
			await db
				.update(collections)
				.set({ maintenanceExempt: true })
				.where(eq(collections.id, collectionId));
			await documentAged(250);
			const archived = await documentAged(250, { collectionId: null });
			await archiveDocument(
				db,
				makeTestActor({ userId: adminId, teamId, isSystemAdmin: true }),
				archived
			);

			const overview = await getMaintenanceOverview(db, systemAdmin(), NOW);

			expect(overview?.team).toEqual({
				score: null,
				counts: { current: 0, overdue: 0, stale: 0, unrated: 1 },
			});
			expect(overview?.collections[0]).toMatchObject({ exempt: true, score: null });
		});

		it('should show an empty collection without a value', async () => {
			const overview = await getMaintenanceOverview(getDb(), systemAdmin(), NOW);

			expect(overview?.collections).toEqual([
				{
					id: collectionId,
					name: 'Alpha',
					icon: null,
					exempt: false,
					score: null,
					counts: { current: 0, overdue: 0, stale: 0, unrated: 0 },
				},
			]);
		});

		it('should show nothing to a member without the capability who manages no collection', async () => {
			const plain = viewer(await member('Plain'), false);
			await documentAged(250);

			expect(await getMaintenanceOverview(getDb(), plain, NOW)).toBeNull();
			expect(await canViewMaintenanceOverview(getDb(), plain)).toBe(false);
			expect(await listMaintenanceDocuments(getDb(), plain, NOW)).toEqual({
				items: [],
				hasMore: false,
				owners: [],
			});
		});

		it('should show a collection manager only the collections they manage, without the team value', async () => {
			const db = getDb();
			const managerId = await member('Manager');
			const other = (
				await createCollection(db, { name: 'Other', teamId, createdById: adminId })
			).id;
			await db
				.insert(collectionPermissions)
				.values({ collectionId, teamId, userId: managerId, permission: 'admin' });
			await db.insert(collectionPermissions).values({
				collectionId: other,
				teamId,
				userId: managerId,
				permission: 'read_write',
			});
			await documentAged(250);
			const foreign = await documentAged(250, { collectionId: other });

			const manager = viewer(managerId, false);
			const overview = await getMaintenanceOverview(db, manager, NOW);
			const list = await listMaintenanceDocuments(db, manager, NOW);

			expect(await canViewMaintenanceOverview(db, manager)).toBe(true);
			expect(overview?.team).toBeNull();
			expect(overview?.collections.map((c) => c.name)).toEqual(['Alpha']);
			expect(overview?.collections[0]?.score).toBe(0);
			expect(list.items.map((i) => i.id)).not.toContain(foreign);
			expect(list.items).toHaveLength(1);
			expect(
				(await listMaintenanceDocuments(db, manager, NOW, { collectionId: other })).items
			).toEqual([]);
		});

		it('should hide a restricted collection from a capability holder who was excluded from it', async () => {
			const holder = viewer(await member('Holder'), true);
			const closed = await restrictedCollection('Closed');
			const secret = await documentAged(250, { collectionId: closed });
			const open = await documentAged(250);

			const overview = await getMaintenanceOverview(getDb(), holder, NOW);
			const list = await listMaintenanceDocuments(getDb(), holder, NOW);

			expect(overview?.collections.map((c) => c.name)).toEqual(['Alpha']);
			expect(list.items.map((i) => i.id)).toEqual([open]);
			expect(list.items.map((i) => i.id)).not.toContain(secret);
			expect(
				(await listMaintenanceDocuments(getDb(), holder, NOW, { collectionId: closed }))
					.items
			).toEqual([]);
		});
	});

	describe('listMaintenanceDocuments', () => {
		it('should list overdue and stale documents, longest unverified first', async () => {
			await documentAged(10);
			const overdue = await documentAged(150);
			const stale = await documentAged(250);

			const list = await listMaintenanceDocuments(getDb(), systemAdmin(), NOW);

			expect(list.items.map((i) => [i.id, i.state, i.ageDays])).toEqual([
				[stale, 'stale', 250],
				[overdue, 'overdue', 150],
			]);
			expect(list.items[0]).toMatchObject({ collectionName: 'Alpha', ownerId: adminId });
			expect(list.hasMore).toBe(false);
		});

		it('should leave out documents of exempt collections and of other teams', async () => {
			const db = getDb();
			const exempt = (
				await createCollection(db, { name: 'Exempt', teamId, createdById: adminId })
			).id;
			await db
				.update(collections)
				.set({ maintenanceExempt: true })
				.where(eq(collections.id, exempt));
			const inbox = (
				await createCollection(db, { name: 'Inbox', teamId, createdById: adminId })
			).id;
			await db.update(teams).set({ inboxCollectionId: inbox }).where(eq(teams.id, teamId));
			const foreign = await seedTestTeam('overview-foreign-' + crypto.randomUUID(), db);
			await documentAged(250, { collectionId: exempt });
			await documentAged(250, { collectionId: inbox });
			await documentAged(250, {
				teamId: foreign.team.id,
				createdById: foreign.user.id,
				collectionId: null,
			});
			const rated = await documentAged(250, { collectionId: null });

			const list = await listMaintenanceDocuments(db, systemAdmin(), NOW);

			expect(list.items.map((i) => i.id)).toEqual([rated]);
		});

		it('should filter by collection and by responsible person', async () => {
			const db = getDb();
			const beta = (
				await createCollection(db, { name: 'Beta', teamId, createdById: adminId })
			).id;
			const annaId = await member('Anna');
			const inAlpha = await documentAged(250);
			const inBeta = await documentAged(240, { collectionId: beta, createdById: annaId });

			const byCollection = await listMaintenanceDocuments(db, systemAdmin(), NOW, {
				collectionId: beta,
			});
			const byOwner = await listMaintenanceDocuments(db, systemAdmin(), NOW, {
				ownerId: adminId,
			});

			expect(byCollection.items.map((i) => i.id)).toEqual([inBeta]);
			expect(byOwner.items.map((i) => i.id)).toEqual([inAlpha]);
			// The filter keeps offering everyone, not only the selected person.
			expect(byOwner.owners.map((o) => o.id).sort()).toEqual([adminId, annaId].sort());
		});

		it('should report that more documents match than one page shows', async () => {
			const db = getDb();
			const rows = Array.from({ length: MAINTENANCE_LIST_LIMIT + 1 }, (_, i) => ({
				teamId,
				createdById: adminId,
				collectionId,
				title: `Bulk ${i}`,
				verifiedAt: daysAgo(300 + i),
			}));
			await db.insert(documents).values(rows);

			const list = await listMaintenanceDocuments(db, systemAdmin(), NOW);

			expect(list.items).toHaveLength(MAINTENANCE_LIST_LIMIT);
			expect(list.hasMore).toBe(true);
		});
	});
});
