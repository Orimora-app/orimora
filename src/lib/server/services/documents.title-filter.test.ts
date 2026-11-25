import { describe, it, expect } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { documents } from '#lib/server/db/schema/index.ts';
import { listDocuments, countDocuments } from './document-queries';

describe('listDocuments title filter (O1)', () => {
	const { getDb } = useTestTransaction();

	it('filters by exact title (case-insensitive), optionally scoped by parent', async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('doc-title-' + Date.now(), db);

		const [parentA] = await db
			.insert(documents)
			.values({ teamId: team.id, createdById: user.id, title: 'ParentA' })
			.returning();
		const [parentB] = await db
			.insert(documents)
			.values({ teamId: team.id, createdById: user.id, title: 'ParentB' })
			.returning();
		await db.insert(documents).values([
			{ teamId: team.id, createdById: user.id, title: 'Same', parentDocumentId: parentA!.id },
			{ teamId: team.id, createdById: user.id, title: 'Same', parentDocumentId: parentB!.id },
			{ teamId: team.id, createdById: user.id, title: 'Root' },
		]);

		// Title only (case-insensitive) → both "Same" docs across parents.
		const sameAll = await listDocuments(db, team.id, { title: 'same' });
		expect(sameAll).toHaveLength(2);
		expect(sameAll.every((d) => d.title === 'Same')).toBe(true);
		expect(await countDocuments(db, team.id, { title: 'same' })).toBe(2);

		// Title + parent → exactly the one under parentA.
		const sameA = await listDocuments(db, team.id, {
			title: 'Same',
			parentDocumentId: parentA!.id,
		});
		expect(sameA).toHaveLength(1);
		expect(sameA[0]!.parentDocumentId).toBe(parentA!.id);

		// Non-matching title → none.
		expect(await listDocuments(db, team.id, { title: 'Nope' })).toHaveLength(0);
		expect(await countDocuments(db, team.id, { title: 'Nope' })).toBe(0);

		// A unique title still resolves.
		const root = await listDocuments(db, team.id, { title: 'root' });
		expect(root).toHaveLength(1);
		expect(root[0]!.title).toBe('Root');
	});
});
