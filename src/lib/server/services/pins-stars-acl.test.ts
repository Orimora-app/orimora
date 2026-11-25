/**
 * A3-L-10: pin/star creation must confirm READ access to the target document,
 * not merely its existence in the team — otherwise pinning/starring a
 * restricted-collection doc the actor was excluded from succeeds/fails
 * distinguishably, an existence oracle. A not-readable doc returns null (→ 404),
 * the same as a missing one.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { collections, users } from '#lib/server/db/schema/index.ts';
import { createDocument } from './documents';
import { createPin } from './pins';
import { createStar } from './stars';
import type { ReadAccessContext } from './access-control';

describe('pins/stars creation read-access gate (A3-L-10)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let outsiderId: string;
	let restrictedDocId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('pinstar-acl-' + Date.now(), db);
		teamId = seeded.team.id;
		ownerId = seeded.user.id;

		// A second team member with NO grant on the restricted collection.
		outsiderId = takeFirst(
			await db
				.insert(users)
				.values({ email: `outsider-${Date.now()}@x.com`, name: 'Outsider', teamId })
				.returning(),
			'pinstar:outsider'
		).id;

		const restricted = takeFirst(
			await db
				.insert(collections)
				.values({ name: 'Restricted', teamId, createdById: ownerId, isRestricted: true })
				.returning(),
			'pinstar:restricted-collection'
		);
		const doc = await createDocument(db, {
			title: 'Secret',
			teamId,
			collectionId: restricted.id,
			createdById: ownerId,
		});
		restrictedDocId = doc.id;
	});

	const accessOf = (userId: string): ReadAccessContext => ({
		userId,
		teamId,
		isSystemAdmin: false,
	});

	it('an excluded member cannot pin a restricted doc (null → 404)', async () => {
		const db = getDb();
		expect(await createPin(db, accessOf(outsiderId), restrictedDocId)).toBeNull();
	});

	it('an excluded member cannot star a restricted doc (null → 404)', async () => {
		const db = getDb();
		expect(await createStar(db, accessOf(outsiderId), restrictedDocId)).toBeNull();
	});

	it('the document owner can pin + star their restricted doc', async () => {
		const db = getDb();
		expect(await createPin(db, accessOf(ownerId), restrictedDocId)).not.toBeNull();
		expect(await createStar(db, accessOf(ownerId), restrictedDocId)).not.toBeNull();
	});

	it('a non-existent / foreign documentId returns null (no oracle)', async () => {
		const db = getDb();
		const fake = '00000000-0000-0000-0000-000000000000';
		expect(await createPin(db, accessOf(ownerId), fake)).toBeNull();
		expect(await createStar(db, accessOf(ownerId), fake)).toBeNull();
	});
});
