/**
 * The maintenance overview page: who may open it and what the filters accept.
 * Values and list are tested with the service.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { load } from './+page.server';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import { collectionPermissions, documents, users } from '#lib/server/db/schema/index.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import type {
	MaintenanceDocumentList,
	MaintenanceOverview,
} from '#lib/server/services/maintenance-overview.ts';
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
		filter: { collectionId: string | null; ownerId: string | null };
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
		const data = await run(['settings.maintenance'], '?collection=nope&owner=1%27--');

		expect(data.filter).toEqual({ collectionId: null, ownerId: null });
		expect(data.list.items).toHaveLength(1);
	});

	it('should apply the collection filter', async () => {
		const data = await run(['settings.maintenance'], `?collection=${crypto.randomUUID()}`);

		expect(data.list.items).toEqual([]);
	});
});
