import { describe, it, expect, beforeAll } from 'vitest';
import {
	createCollection,
	listCollections,
	findCollection,
	updateCollection,
	deleteCollection,
} from './collections';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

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
	});
});
