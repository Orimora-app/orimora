/**
 * What an issuer may hand to an API key, and creating a key with its
 * collection access in one step. The rule under test: a key never carries a
 * grant its issuer does not hold.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { apiKeys, collections, users } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import { validateApiKey } from './api-keys';
import { loadAccessMap, resolveCollectionAccess } from './api-key-access';
import { createCollection } from './collections';
import { createApiKeyWithCollectionAccess, findGrantRefusal } from './api-key-grants';

describe('API key grants (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let memberId: string;
	let openId: string;
	let restrictedId: string;
	let foreignId: string;

	beforeAll(async () => {
		const db = getDb();
		const seeded = await seedTestTeam('key-grants-' + Date.now(), db);
		teamId = seeded.team.id;
		ownerId = seeded.user.id;
		const [member] = await db
			.insert(users)
			.values({ email: `member-${Date.now()}@example.com`, name: 'Member', teamId })
			.returning();
		memberId = member!.id;

		openId = (await createCollection(db, { name: 'Open', teamId, createdById: ownerId })).id;
		restrictedId = (
			await createCollection(db, { name: 'Restricted', teamId, createdById: ownerId })
		).id;
		await db
			.update(collections)
			.set({ isRestricted: true })
			.where(eq(collections.id, restrictedId));

		const other = await seedTestTeam('key-grants-other-' + Date.now(), db);
		foreignId = (
			await createCollection(db, {
				name: 'Foreign',
				teamId: other.team.id,
				createdById: other.user.id,
			})
		).id;
	}, 30_000);

	const member = () => ({ userId: memberId, teamId, isSystemAdmin: false });
	const owner = () => ({ userId: ownerId, teamId, isSystemAdmin: false });

	async function keyCount(userId: string): Promise<number> {
		return (await getDb().select().from(apiKeys).where(eq(apiKeys.userId, userId))).length;
	}

	describe('findGrantRefusal', () => {
		it('should allow a collection the issuer can access', async () => {
			expect(
				await findGrantRefusal(getDb(), member(), [
					{ collectionId: openId, access: 'read_write' },
				])
			).toBeNull();
		});

		it('should refuse a restricted collection the issuer was not given', async () => {
			expect(
				await findGrantRefusal(getDb(), member(), [
					{ collectionId: restrictedId, access: 'read' },
				])
			).toEqual({ reason: 'no_access' });
		});

		it('should allow the same collection for the one who may access it', async () => {
			expect(
				await findGrantRefusal(getDb(), owner(), [
					{ collectionId: restrictedId, access: 'read_write' },
				])
			).toBeNull();
		});

		it('should always allow hiding a collection', async () => {
			expect(
				await findGrantRefusal(getDb(), member(), [
					{ collectionId: restrictedId, access: 'none' },
				])
			).toBeNull();
		});

		it('should refuse a collection of another team', async () => {
			expect(
				await findGrantRefusal(getDb(), owner(), [
					{ collectionId: foreignId, access: 'read' },
				])
			).toEqual({ reason: 'not_in_team', collectionIds: [foreignId] });
		});
	});

	describe('createApiKeyWithCollectionAccess', () => {
		it('should create a restricted key that reaches only what was selected', async () => {
			const db = getDb();

			const result = await createApiKeyWithCollectionAccess(db, owner(), {
				name: 'Selected only',
				scopes: ['read', 'write'],
				collectionScopes: [
					{ collectionId: openId, access: 'read' },
					{ collectionId: restrictedId, access: 'read_write' },
				],
			});

			expect(result.ok).toBe(true);
			if (!result.ok) return;
			const validated = await validateApiKey(db, result.key.token);
			expect(validated?.restrictedMode).toBe(true);
			const map = await loadAccessMap(db, validated!);
			expect(resolveCollectionAccess(map, openId)).toBe('read');
			expect(resolveCollectionAccess(map, restrictedId)).toBe('read_write');
		});

		it('should hide every collection that was not selected', async () => {
			const db = getDb();

			const result = await createApiKeyWithCollectionAccess(db, member(), {
				name: 'One collection',
				scopes: ['read'],
				collectionScopes: [{ collectionId: openId, access: 'read' }],
			});

			expect(result.ok).toBe(true);
			if (!result.ok) return;
			const map = await loadAccessMap(db, (await validateApiKey(db, result.key.token))!);
			expect(resolveCollectionAccess(map, restrictedId)).toBe('none');
		});

		it('should create no key when a grant is refused', async () => {
			const before = await keyCount(memberId);

			const result = await createApiKeyWithCollectionAccess(getDb(), member(), {
				name: 'Too much',
				scopes: ['read', 'write'],
				collectionScopes: [
					{ collectionId: openId, access: 'read' },
					{ collectionId: restrictedId, access: 'read_write' },
				],
			});

			expect(result).toEqual({ ok: false, refusal: { reason: 'no_access' } });
			expect(await keyCount(memberId)).toBe(before);
		});

		it('should belong to the issuer', async () => {
			const db = getDb();

			const result = await createApiKeyWithCollectionAccess(db, member(), {
				name: 'Mine',
				scopes: ['read'],
				collectionScopes: [{ collectionId: openId, access: 'read' }],
			});

			expect(result.ok).toBe(true);
			if (!result.ok) return;
			const row = takeFirst(
				await db.select().from(apiKeys).where(eq(apiKeys.id, result.key.id))
			);
			expect(row.userId).toBe(memberId);
			expect(row.teamId).toBe(teamId);
		});
	});
});
