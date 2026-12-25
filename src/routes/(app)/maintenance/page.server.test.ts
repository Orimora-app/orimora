/**
 * The maintenance overview page: who may open it and what the filters accept.
 * Values and list are tested with the service.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { load } from './+page.server';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import {
	collectionPermissions,
	documents,
	groupMemberships,
	groups,
	users,
} from '#lib/server/db/schema/index.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import type {
	MaintenanceDocumentList,
	MaintenanceOverview,
} from '#lib/server/services/maintenance-overview.ts';
import {
	MAINTENANCE_GROUP_MIN_MEMBERS,
	type GroupMaintenanceValue,
} from '#lib/server/services/maintenance-groups.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

const HTTP_FORBIDDEN = 403;
const LONG_AGO = new Date('2020-01-01T00:00:00Z');

describe('Maintenance overview page', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let memberId: string;
	let collectionId: string;
	let documentId: string;

	beforeEach(async () => {
		const db = getDb();
		const seed = await seedTestTeam('maint-page-' + crypto.randomUUID(), db);
		teamId = seed.team.id;
		memberId = takeFirst(
			await db
				.insert(users)
				.values({ email: `m-${crypto.randomUUID()}@example.com`, name: 'Member', teamId })
				.returning()
		).id;
		collectionId = (
			await createCollection(db, { name: 'Handbook', teamId, createdById: seed.user.id })
		).id;
		documentId = (
			await createDocument(db, {
				teamId,
				createdById: seed.user.id,
				collectionId,
				title: 'Old',
			})
		).id;
		await db
			.update(documents)
			.set({ verifiedAt: LONG_AGO })
			.where(eq(documents.id, documentId));
	});

	interface PageData {
		overview: MaintenanceOverview;
		list: MaintenanceDocumentList;
		groups: GroupMaintenanceValue[];
		groupMinMembers: number;
		filter: { collectionId: string | null; ownerId: string | null; groupId: string | null };
		canChangeSettings: boolean;
	}
	async function run(capabilities: Capability[], query = ''): Promise<PageData> {
		return (await load({
			locals: {
				db: getDb(),
				user: { id: memberId, teamId, isSystemAdmin: false },
				capabilities: new Set<Capability>(capabilities),
			},
			url: new URL(`http://localhost/maintenance${query}`),
		} as unknown as Parameters<typeof load>[0])) as PageData;
	}

	it('should answer 403 for a member without the capability who manages no collection', async () => {
		await expect(run([])).rejects.toMatchObject({ status: HTTP_FORBIDDEN });
	});

	it('should show the team value and the waiting documents to a capability holder', async () => {
		const data = await run(['settings.maintenance']);

		expect(data.overview.team?.counts.stale).toBe(1);
		expect(data.overview.collections.map((c) => c.name)).toEqual(['Handbook']);
		expect(data.list.items.map((i) => i.id)).toEqual([documentId]);
		expect(data.canChangeSettings).toBe(true);
	});

	it('should show a collection manager their collection without the team value', async () => {
		await getDb()
			.insert(collectionPermissions)
			.values({ collectionId, teamId, userId: memberId, permission: 'admin' });

		const data = await run([]);

		expect(data.overview.team).toBeNull();
		expect(data.overview.collections.map((c) => c.name)).toEqual(['Handbook']);
		expect(data.canChangeSettings).toBe(false);
	});

	it('should ignore filter values that are not ids', async () => {
		const data = await run(['settings.maintenance'], '?collection=nope&owner=1%27--&group=x');

		expect(data.filter).toEqual({ collectionId: null, ownerId: null, groupId: null });
		expect(data.list.items).toHaveLength(1);
	});

	it('should apply the collection filter', async () => {
		const data = await run(['settings.maintenance'], `?collection=${crypto.randomUUID()}`);

		expect(data.list.items).toEqual([]);
	});

	async function groupOf(size: number): Promise<string> {
		const db = getDb();
		const group = takeFirst(
			await db.insert(groups).values({ teamId, name: 'Engineering' }).returning()
		);
		for (let i = 0; i < size; i += 1) {
			const user = takeFirst(
				await db
					.insert(users)
					.values({
						email: `g-${crypto.randomUUID()}@example.com`,
						name: `G${i}`,
						teamId,
					})
					.returning()
			);
			await db.insert(groupMemberships).values({ groupId: group.id, userId: user.id });
		}
		return group.id;
	}

	it('should show group values to a capability holder and apply the group filter', async () => {
		const groupId = await groupOf(MAINTENANCE_GROUP_MIN_MEMBERS);

		const data = await run(['settings.maintenance'], `?group=${groupId}`);

		expect(data.groups.map((g) => g.name)).toEqual(['Engineering']);
		expect(data.groupMinMembers).toBe(MAINTENANCE_GROUP_MIN_MEMBERS);
		expect(data.filter.groupId).toBe(groupId);
		expect(data.list.items).toEqual([]);
	});

	it('should show no group values to a collection manager', async () => {
		await groupOf(MAINTENANCE_GROUP_MIN_MEMBERS);
		await getDb()
			.insert(collectionPermissions)
			.values({ collectionId, teamId, userId: memberId, permission: 'admin' });

		const data = await run([]);

		expect(data.groups).toEqual([]);
	});
});
