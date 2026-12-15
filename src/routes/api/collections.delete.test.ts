/**
 * collections.delete route — AK-I-1.
 *
 * Deleting a collection detaches its documents. A restricted collection that
 * still holds documents is refused with 409, because detaching them would make
 * them readable for the whole team.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { POST as deleteCollectionRoute } from './collections.delete/+server';
import { createDocument } from '#lib/server/services/documents.ts';
import { createCollection, findCollection } from '#lib/server/services/collections.ts';
import { collections, documents } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../tests/helpers/db';
import { createApiRequestEvent } from '../../tests/helpers/mock-api-event';
import type { User } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;

describe('collections.delete route (AK-I-1)', () => {
	const { getDb } = useTestTransaction();
	let user: User;
	let teamId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('coldel-' + Date.now(), getDb());
		user = { ...seeded.user, isSystemAdmin: false };
		teamId = seeded.team.id;
	});

	function event(id: string, capabilities: Capability[] = ['collection.delete_any']) {
		return createApiRequestEvent({
			db: getDb(),
			user,
			method: 'POST',
			path: '/collections.delete',
			body: { id },
			capabilities: new Set<Capability>(capabilities),
		});
	}

	async function collectionWithDocument(name: string, isRestricted: boolean) {
		const db = getDb();
		const col = await createCollection(db, { name, teamId, createdById: user.id });
		if (isRestricted) {
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, col.id));
		}
		const doc = await createDocument(db, {
			teamId,
			createdById: user.id,
			collectionId: col.id,
			title: `${name} doc`,
		});
		return { col, doc };
	}

	it('should delete the collection and detach its document', async () => {
		const { col, doc } = await collectionWithDocument('Open', false);

		const res = await deleteCollectionRoute(event(col.id));

		expect(res.status).toBe(HTTP_OK);
		expect(await findCollection(getDb(), col.id, teamId)).toBeNull();
		const row = takeFirst(
			await getDb()
				.select({ collectionId: documents.collectionId })
				.from(documents)
				.where(eq(documents.id, doc.id))
		);
		expect(row.collectionId).toBeNull();
	});

	it('should answer 409 for a restricted collection that holds a document', async () => {
		const { col } = await collectionWithDocument('Restricted', true);

		const res = await deleteCollectionRoute(event(col.id));

		expect(res.status).toBe(HTTP_CONFLICT);
		expect(await findCollection(getDb(), col.id, teamId)).not.toBeNull();
	});

	it('should answer 403 without the delete capability', async () => {
		const { col } = await collectionWithDocument('No right', false);

		const res = await deleteCollectionRoute(event(col.id, []));

		expect(res.status).toBe(HTTP_FORBIDDEN);
		expect(await findCollection(getDb(), col.id, teamId)).not.toBeNull();
	});
});
