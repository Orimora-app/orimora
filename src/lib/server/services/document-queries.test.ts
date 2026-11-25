/**
 * Regression test for TD-5: listDocuments must honour an explicit collectionId
 * filter even in `recent` (ordering) mode. The bug gated the collectionId/parent/
 * title filters behind `applyCollectionFilters = !recent`, so a recent list with a
 * collectionId returned documents from ALL collections while the count was scoped.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { useTestTransaction, seedTestTeam, takeFirst } from '../../../tests/helpers/db';
import { collections, documents } from '#lib/server/db/schema/index.ts';
import { listDocuments, countDocuments } from './document-queries';

const SUFFIX = `docq-${Date.now()}`;

describe('listDocuments collectionId filter (TD-5)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let colA: string;
	let colB: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam(SUFFIX, db);
		teamId = seeded.team.id;

		colA = takeFirst(
			await db
				.insert(collections)
				.values({ name: `A ${SUFFIX}`, teamId })
				.returning(),
			'colA'
		).id;
		colB = takeFirst(
			await db
				.insert(collections)
				.values({ name: `B ${SUFFIX}`, teamId })
				.returning(),
			'colB'
		).id;

		await db.insert(documents).values([
			{ teamId, collectionId: colA, title: 'A-1' },
			{ teamId, collectionId: colA, title: 'A-2' },
			{ teamId, collectionId: colB, title: 'B-1' },
		]);
	});

	it('scopes a recent-ordered list to the requested collection', async () => {
		const docs = await listDocuments(getDb(), teamId, { collectionId: colA, recent: true });
		expect(docs.length).toBe(2);
		expect(docs.every((d) => d.collectionId === colA)).toBe(true);
	});

	it('matches countDocuments for the same collection (list/count parity)', async () => {
		const db = getDb();
		const docs = await listDocuments(db, teamId, { collectionId: colA, recent: true });
		const total = await countDocuments(db, teamId, { collectionId: colA });
		expect(docs.length).toBe(total);
	});

	it('returns all collections when no collectionId is given (recent feed)', async () => {
		const docs = await listDocuments(getDb(), teamId, { recent: true });
		const ours = docs.filter((d) => d.collectionId === colA || d.collectionId === colB);
		expect(ours.length).toBe(3);
	});
});
