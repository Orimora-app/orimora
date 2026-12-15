import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
	createCollection,
	listCollections,
	findCollection,
	updateCollection,
	deleteCollection,
	RestrictedCollectionNotEmptyError,
} from './collections';
import { createDocument } from './documents';
import { collections, documents } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';

const BACKFILL_MIGRATION = new URL(
	'../db/migrations/0108_deleted_collections_hold_no_documents.sql',
	import.meta.url
);

describe('Collections Service (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const { team, user } = await seedTestTeam('col-' + Date.now(), getDb());
		teamId = team.id;
		userId = user.id;
	});

	it('seedTestTeam – creates a team and user', () => {
		expect(teamId).toBeTruthy();
		expect(userId).toBeTruthy();
	});

	describe('createCollection', () => {
		it('creates a collection with required fields', async () => {
			const db = getDb();

			const collection = await createCollection(db, {
				name: 'Engineering',
				teamId,
				createdById: userId,
			});

			expect(collection.id).toBeTruthy();
			expect(collection.name).toBe('Engineering');
			expect(collection.teamId).toBe(teamId);
			expect(collection.deletedAt).toBeNull();
		});

		it('creates a collection with icon and color', async () => {
			const db = getDb();

			const collection = await createCollection(db, {
				name: 'Design',
				icon: '🎨',
				color: '#8b5cf6',
				teamId,
				createdById: userId,
			});

			expect(collection.icon).toBe('🎨');
			expect(collection.color).toBe('#8b5cf6');
		});
	});

	describe('listCollections', () => {
		it('returns the team’s collections', async () => {
			const db = getDb();

			const collections = await listCollections(db, teamId);
			expect(collections.length).toBeGreaterThanOrEqual(2);
			expect(collections.every((c) => c.teamId === teamId)).toBe(true);
		});

		it('does not return soft-deleted collections', async () => {
			const db = getDb();

			const toDelete = await createCollection(db, {
				name: 'Zum Löschen',
				teamId,
				createdById: userId,
			});

			await deleteCollection(db, toDelete.id, teamId);
			const collections = await listCollections(db, teamId);
			const found = collections.find((c) => c.id === toDelete.id);

			expect(found).toBeUndefined();
		});

		it('does not return collections of other teams', async () => {
			const db = getDb();

			const { team: otherTeam, user: otherUser } = await seedTestTeam(
				'other-' + Date.now(),
				db
			);
			await createCollection(db, {
				name: 'Andere Collection',
				teamId: otherTeam.id,
				createdById: otherUser.id,
			});

			const collections = await listCollections(db, teamId);
			const leaked = collections.find((c) => c.teamId === otherTeam.id);

			expect(leaked).toBeUndefined();
		});
	});

	describe('updateCollection', () => {
		it('updates name and icon', async () => {
			const db = getDb();

			const col = await createCollection(db, {
				name: 'Alt',
				teamId,
				createdById: userId,
			});

			const updated = await updateCollection(db, col.id, teamId, {
				name: 'Neu',
				icon: '📁',
			});

			expect(updated?.name).toBe('Neu');
			expect(updated?.icon).toBe('📁');
		});

		it('returns null when the collection does not exist', async () => {
			const db = getDb();

			const result = await updateCollection(
				db,
				'00000000-0000-0000-0000-000000000000',
				teamId,
				{ name: 'Ghost' }
			);

			expect(result).toBeNull();
		});
	});

	describe('deleteCollection', () => {
		it('soft-deletes a collection', async () => {
			const db = getDb();

			const col = await createCollection(db, {
				name: 'Zu löschen',
				teamId,
				createdById: userId,
			});

			const deleted = await deleteCollection(db, col.id, teamId);
			expect(deleted).not.toBeNull();
			expect(deleted?.id).toBe(col.id);

			// No longer in the list after soft-delete
			const found = await findCollection(db, col.id, teamId);
			expect(found).toBeNull();
		});

		it('returns null on a double delete', async () => {
			const db = getDb();

			const col = await createCollection(db, {
				name: 'Zweimal löschen',
				teamId,
				createdById: userId,
			});

			await deleteCollection(db, col.id, teamId);
			const secondDelete = await deleteCollection(db, col.id, teamId);

			expect(secondDelete).toBeNull();
		});

		it('should detach the documents of a deleted collection, trashed ones included', async () => {
			const db = getDb();
			const col = await createCollection(db, { name: 'Open', teamId, createdById: userId });
			const kept = await createCollection(db, { name: 'Kept', teamId, createdById: userId });
			const live = await createDocument(db, {
				title: 'Live',
				collectionId: col.id,
				teamId,
				createdById: userId,
			});
			const trashed = await createDocument(db, {
				title: 'Trashed',
				collectionId: col.id,
				teamId,
				createdById: userId,
			});
			await db
				.update(documents)
				.set({ deletedAt: new Date() })
				.where(eq(documents.id, trashed.id));
			const elsewhere = await createDocument(db, {
				title: 'Elsewhere',
				collectionId: kept.id,
				teamId,
				createdById: userId,
			});

			await deleteCollection(db, col.id, teamId);

			expect((await collectionOf(live.id)).collectionId).toBeNull();
			expect((await collectionOf(trashed.id)).collectionId).toBeNull();
			expect((await collectionOf(elsewhere.id)).collectionId).toBe(kept.id);
		});

		it('should refuse to delete a restricted collection that holds a document', async () => {
			const db = getDb();
			const col = await restrictedCollection('Restricted');
			const doc = await createDocument(db, {
				title: 'Secret',
				collectionId: col.id,
				teamId,
				createdById: userId,
			});

			await expect(deleteCollection(db, col.id, teamId)).rejects.toBeInstanceOf(
				RestrictedCollectionNotEmptyError
			);

			expect(await findCollection(db, col.id, teamId)).not.toBeNull();
			expect((await collectionOf(doc.id)).collectionId).toBe(col.id);
		});

		it('should refuse a restricted collection whose only document is in the trash', async () => {
			const db = getDb();
			const col = await restrictedCollection('Restricted trash');
			const doc = await createDocument(db, {
				title: 'Trashed secret',
				collectionId: col.id,
				teamId,
				createdById: userId,
			});
			await db
				.update(documents)
				.set({ deletedAt: new Date() })
				.where(eq(documents.id, doc.id));

			await expect(deleteCollection(db, col.id, teamId)).rejects.toBeInstanceOf(
				RestrictedCollectionNotEmptyError
			);
		});

		it('should delete an empty restricted collection', async () => {
			const db = getDb();
			const col = await restrictedCollection('Restricted empty');

			const deleted = await deleteCollection(db, col.id, teamId);

			expect(deleted?.id).toBe(col.id);
		});

		it('should not delete a collection of another team', async () => {
			const db = getDb();
			const other = await seedTestTeam('col-other-' + Date.now(), db);
			const col = await createCollection(db, { name: 'Mine', teamId, createdById: userId });

			expect(await deleteCollection(db, col.id, other.team.id)).toBeNull();
			expect(await findCollection(db, col.id, teamId)).not.toBeNull();
		});
	});

	describe('migration 0108 (deleted collections hold no documents)', () => {
		async function runBackfill() {
			const db = getDb();
			for (const statement of readFileSync(BACKFILL_MIGRATION, 'utf8').split(
				'--> statement-breakpoint'
			)) {
				await db.execute(sql.raw(statement));
			}
		}

		/** A collection deleted the old way: `deletedAt` set, documents left assigned. */
		async function deletedTheOldWay(name: string, isRestricted: boolean) {
			const db = getDb();
			const col = isRestricted
				? await restrictedCollection(name)
				: await createCollection(db, { name, teamId, createdById: userId });
			const doc = await createDocument(db, {
				title: `${name} doc`,
				collectionId: col.id,
				teamId,
				createdById: userId,
			});
			await db
				.update(collections)
				.set({ deletedAt: new Date() })
				.where(eq(collections.id, col.id));
			return { col, doc };
		}

		it('should detach documents of a deleted unrestricted collection', async () => {
			const { col, doc } = await deletedTheOldWay('Old open', false);

			await runBackfill();

			expect((await collectionOf(doc.id)).collectionId).toBeNull();
			expect(await findCollection(getDb(), col.id, teamId)).toBeNull();
		});

		it('should restore a deleted restricted collection that still holds documents', async () => {
			const { col, doc } = await deletedTheOldWay('Old restricted', true);

			await runBackfill();

			const restored = await findCollection(getDb(), col.id, teamId);
			expect(restored?.isRestricted).toBe(true);
			expect((await collectionOf(doc.id)).collectionId).toBe(col.id);
		});

		it('should leave documents of live collections alone and be repeatable', async () => {
			const db = getDb();
			const col = await createCollection(db, { name: 'Live', teamId, createdById: userId });
			const doc = await createDocument(db, {
				title: 'Stays',
				collectionId: col.id,
				teamId,
				createdById: userId,
			});

			await runBackfill();
			await runBackfill();

			expect((await collectionOf(doc.id)).collectionId).toBe(col.id);
		});
	});

	async function restrictedCollection(name: string) {
		const db = getDb();
		const col = await createCollection(db, { name, teamId, createdById: userId });
		await db.update(collections).set({ isRestricted: true }).where(eq(collections.id, col.id));
		return col;
	}

	async function collectionOf(documentId: string) {
		return takeFirst(
			await getDb()
				.select({ collectionId: documents.collectionId })
				.from(documents)
				.where(eq(documents.id, documentId))
		);
	}
});
