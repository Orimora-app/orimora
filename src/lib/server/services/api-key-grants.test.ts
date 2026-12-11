/**
 * What an issuer may hand to an API key. The rule under test: a key never
 * carries a grant its issuer does not hold.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { collections, users } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { createCollection } from './collections';
import { findGrantRefusal } from './api-key-grants';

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
});
