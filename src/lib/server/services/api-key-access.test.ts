import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { createApiKey, validateApiKey } from './api-keys';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { apiKeys } from '#lib/server/db/schema/index.ts';
import { eq } from 'drizzle-orm';
import {
	loadAccessMap,
	resolveCollectionAccess,
	resolveDocumentAccess,
	listAccessibleCollectionIds,
	listWritableCollectionIds,
	canRead,
	canWrite,
	filterCollections,
	filterDocuments,
	setCollectionScopes,
	getCollectionScopes,
	setDocumentOverride,
	removeDocumentOverride,
	getDocumentOverrides,
} from './api-key-access';

describe('API Key Access Control (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	let collectionA: { id: string; name: string };
	let collectionB: { id: string; name: string };
	let collectionC: { id: string; name: string };

	let docInA: { id: string; collectionId: string | null };
	let docInB: { id: string; collectionId: string | null };
	let docInC: { id: string; collectionId: string | null };

	let unrestrictedToken: string;
	let restrictedToken: string;
	let restrictedKeyId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('akaccess-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;

		[collectionA, collectionB, collectionC] = await Promise.all([
			createCollection(db, { name: 'Col-A', teamId, createdById: userId }),
			createCollection(db, { name: 'Col-B', teamId, createdById: userId }),
			createCollection(db, { name: 'Col-C', teamId, createdById: userId }),
		]);

		[docInA, docInB, docInC] = await Promise.all([
			createDocument(db, {
				title: 'Doc-A1',
				collectionId: collectionA.id,
				teamId,
				createdById: userId,
			}),
			createDocument(db, {
				title: 'Doc-B1',
				collectionId: collectionB.id,
				teamId,
				createdById: userId,
			}),
			createDocument(db, {
				title: 'Doc-C1',
				collectionId: collectionC.id,
				teamId,
				createdById: userId,
			}),
		]);

		const unrestrictedKey = await createApiKey(db, userId, teamId, 'Unrestricted', [
			'read',
			'write',
		]);
		unrestrictedToken = unrestrictedKey.token;

		const restrictedKey = await createApiKey(db, userId, teamId, 'Restricted', [
			'read',
			'write',
		]);
		restrictedKeyId = restrictedKey.id;
		restrictedToken = restrictedKey.token;

		await db
			.update(apiKeys)
			.set({ restrictedMode: true })
			.where(eq(apiKeys.id, restrictedKeyId));

		await setCollectionScopes(db, restrictedKeyId, teamId, [
			{ collectionId: collectionA.id, access: 'read_write' },
			{ collectionId: collectionB.id, access: 'read' },
		]);
	});

	describe('canRead / canWrite helpers', () => {
		it('canRead returns correct values', () => {
			expect(canRead('none')).toBe(false);
			expect(canRead('read')).toBe(true);
			expect(canRead('read_write')).toBe(true);
		});

		it('canWrite returns correct values', () => {
			expect(canWrite('none')).toBe(false);
			expect(canWrite('read')).toBe(false);
			expect(canWrite('read_write')).toBe(true);
		});
	});

	describe('loadAccessMap – unrestricted key', () => {
		it('returns restrictedMode = false with empty maps', async () => {
			const db = getDb();
			const key = await validateApiKey(db, unrestrictedToken);
			expect(key).not.toBeNull();
			const map = await loadAccessMap(db, key!);
			expect(map.restrictedMode).toBe(false);
			expect(map.collections.size).toBe(0);
			expect(map.documents.size).toBe(0);
		});
	});

	describe('loadAccessMap – restricted key', () => {
		it('loads collection scopes into the map', async () => {
			const db = getDb();
			const key = await validateApiKey(db, restrictedToken);
			expect(key).not.toBeNull();
			const map = await loadAccessMap(db, key!);
			expect(map.restrictedMode).toBe(true);
			expect(map.collections.get(collectionA.id)).toBe('read_write');
			expect(map.collections.get(collectionB.id)).toBe('read');
			expect(map.collections.has(collectionC.id)).toBe(false);
		});
	});

	describe('resolveCollectionAccess', () => {
		it('unrestricted key returns read_write for any collection', async () => {
			const db = getDb();
			const key = await validateApiKey(db, unrestrictedToken);
			const map = await loadAccessMap(db, key!);
			expect(resolveCollectionAccess(map, collectionA.id)).toBe('read_write');
			expect(resolveCollectionAccess(map, collectionC.id)).toBe('read_write');
			expect(resolveCollectionAccess(map, '00000000-0000-0000-0000-000000000000')).toBe(
				'read_write'
			);
		});

		it('restricted key returns configured access or none', async () => {
			const db = getDb();
			const key = await validateApiKey(db, restrictedToken);
			const map = await loadAccessMap(db, key!);
			expect(resolveCollectionAccess(map, collectionA.id)).toBe('read_write');
			expect(resolveCollectionAccess(map, collectionB.id)).toBe('read');
			expect(resolveCollectionAccess(map, collectionC.id)).toBe('none');
		});
	});

	describe('resolveDocumentAccess', () => {
		it('inherits from collection when no document override', async () => {
			const db = getDb();
			const key = await validateApiKey(db, restrictedToken);
			const map = await loadAccessMap(db, key!);
			expect(resolveDocumentAccess(map, docInA.id, docInA.collectionId)).toBe('read_write');
			expect(resolveDocumentAccess(map, docInB.id, docInB.collectionId)).toBe('read');
			expect(resolveDocumentAccess(map, docInC.id, docInC.collectionId)).toBe('none');
		});

		it('document override takes precedence over collection', async () => {
			const db = getDb();
			await setDocumentOverride(db, restrictedKeyId, teamId, docInC.id, 'read');

			const key = await validateApiKey(db, restrictedToken);
			const map = await loadAccessMap(db, key!);
			expect(resolveDocumentAccess(map, docInC.id, docInC.collectionId)).toBe('read');

			await removeDocumentOverride(db, restrictedKeyId, teamId, docInC.id);
		});
	});

	describe('listAccessibleCollectionIds', () => {
		it('returns null for unrestricted key', async () => {
			const db = getDb();
			const key = await validateApiKey(db, unrestrictedToken);
			const map = await loadAccessMap(db, key!);
			expect(listAccessibleCollectionIds(map)).toBeNull();
		});

		it('returns only accessible collection IDs for restricted key', async () => {
			const db = getDb();
			const key = await validateApiKey(db, restrictedToken);
			const map = await loadAccessMap(db, key!);
			const ids = listAccessibleCollectionIds(map);
			expect(ids).not.toBeNull();
			expect(ids).toContain(collectionA.id);
			expect(ids).toContain(collectionB.id);
			expect(ids).not.toContain(collectionC.id);
		});
	});

	describe('listWritableCollectionIds', () => {
		it('returns null for unrestricted key', async () => {
			const db = getDb();
			const key = await validateApiKey(db, unrestrictedToken);
			const map = await loadAccessMap(db, key!);
			expect(listWritableCollectionIds(map)).toBeNull();
		});

		it('returns only writable collection IDs for restricted key', async () => {
			const db = getDb();
			const key = await validateApiKey(db, restrictedToken);
			const map = await loadAccessMap(db, key!);
			const ids = listWritableCollectionIds(map);
			expect(ids).not.toBeNull();
			expect(ids).toContain(collectionA.id);
			expect(ids).not.toContain(collectionB.id);
		});
	});

	describe('filterCollections', () => {
		it('returns all items for unrestricted key', async () => {
			const db = getDb();
			const key = await validateApiKey(db, unrestrictedToken);
			const map = await loadAccessMap(db, key!);
			const all = [
				{ id: collectionA.id, name: 'A' },
				{ id: collectionB.id, name: 'B' },
				{ id: collectionC.id, name: 'C' },
			];
			expect(filterCollections(map, all)).toHaveLength(3);
		});

		it('filters out inaccessible collections for restricted key', async () => {
			const db = getDb();
			const key = await validateApiKey(db, restrictedToken);
			const map = await loadAccessMap(db, key!);
			const all = [
				{ id: collectionA.id, name: 'A' },
				{ id: collectionB.id, name: 'B' },
				{ id: collectionC.id, name: 'C' },
			];
			const filtered = filterCollections(map, all);
			expect(filtered).toHaveLength(2);
			expect(filtered.map((c) => c.name)).toEqual(['A', 'B']);
		});
	});

	describe('filterDocuments', () => {
		it('returns all items for unrestricted key', async () => {
			const db = getDb();
			const key = await validateApiKey(db, unrestrictedToken);
			const map = await loadAccessMap(db, key!);
			const docs = [
				{ id: docInA.id, collectionId: docInA.collectionId },
				{ id: docInB.id, collectionId: docInB.collectionId },
				{ id: docInC.id, collectionId: docInC.collectionId },
			];
			expect(filterDocuments(map, docs)).toHaveLength(3);
		});

		it('filters out documents in inaccessible collections for restricted key', async () => {
			const db = getDb();
			const key = await validateApiKey(db, restrictedToken);
			const map = await loadAccessMap(db, key!);
			const docs = [
				{ id: docInA.id, collectionId: docInA.collectionId },
				{ id: docInB.id, collectionId: docInB.collectionId },
				{ id: docInC.id, collectionId: docInC.collectionId },
			];
			const filtered = filterDocuments(map, docs);
			expect(filtered).toHaveLength(2);
		});
	});

	describe('CRUD for scopes', () => {
		it('setCollectionScopes + getCollectionScopes roundtrips', async () => {
			const db = getDb();
			await setCollectionScopes(db, restrictedKeyId, teamId, [
				{ collectionId: collectionA.id, access: 'read' },
				{ collectionId: collectionC.id, access: 'read_write' },
			]);
			const scopes = await getCollectionScopes(db, restrictedKeyId);
			expect(scopes).toHaveLength(2);
			const sorted = scopes.sort((a, b) => a.collectionId.localeCompare(b.collectionId));
			const expected = [
				{ collectionId: collectionA.id, access: 'read' },
				{ collectionId: collectionC.id, access: 'read_write' },
			].sort((a, b) => a.collectionId.localeCompare(b.collectionId));
			expect(sorted).toEqual(expected);

			await setCollectionScopes(db, restrictedKeyId, teamId, [
				{ collectionId: collectionA.id, access: 'read_write' },
				{ collectionId: collectionB.id, access: 'read' },
			]);
		});

		it('setDocumentOverride upserts correctly', async () => {
			const db = getDb();
			await setDocumentOverride(db, restrictedKeyId, teamId, docInC.id, 'read');
			let overrides = await getDocumentOverrides(db, restrictedKeyId);
			expect(overrides.find((o) => o.documentId === docInC.id)?.access).toBe('read');

			await setDocumentOverride(db, restrictedKeyId, teamId, docInC.id, 'read_write');
			overrides = await getDocumentOverrides(db, restrictedKeyId);
			expect(overrides.find((o) => o.documentId === docInC.id)?.access).toBe('read_write');

			await removeDocumentOverride(db, restrictedKeyId, teamId, docInC.id);
			overrides = await getDocumentOverrides(db, restrictedKeyId);
			expect(overrides.find((o) => o.documentId === docInC.id)).toBeUndefined();
		});

		it('setCollectionScopes rejects wrong-team apiKeyId', async () => {
			const db = getDb();
			const fakeTeamId = '00000000-0000-0000-0000-000000000000';
			await expect(
				setCollectionScopes(db, restrictedKeyId, fakeTeamId, [])
			).rejects.toThrow();
		});

		it('setDocumentOverride rejects wrong-team apiKeyId', async () => {
			const db = getDb();
			const fakeTeamId = '00000000-0000-0000-0000-000000000000';
			await expect(
				setDocumentOverride(db, restrictedKeyId, fakeTeamId, docInC.id, 'read')
			).rejects.toThrow();
		});

		it('removeDocumentOverride rejects wrong-team apiKeyId', async () => {
			const db = getDb();
			const fakeTeamId = '00000000-0000-0000-0000-000000000000';
			await expect(
				removeDocumentOverride(db, restrictedKeyId, fakeTeamId, docInC.id)
			).rejects.toThrow();
		});
	});
});
