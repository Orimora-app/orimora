import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, and } from 'drizzle-orm';
import { seedTestTeam, cleanupTeam, getSharedTestDb, takeFirst } from '../../../tests/helpers/db';
import {
	upsertCollectionPermission,
	getCollectionPermissions,
	setCollectionRestricted,
} from './collection-permissions';
import { collections, collectionPermissions } from '../db/schema';

/**
 * Integration tests for {@link upsertCollectionPermission} (F-02-008).
 *
 * The previous implementation issued DELETE + INSERT outside of a
 * transaction, which allowed two concurrent upserts on the same
 * `(collection, user|group)` pair to race into either zero rows or a
 * unique-index violation. Wrapping both statements in `db.transaction`
 * makes the upsert atomic: any concurrent contender either sees the
 * pre-state and serializes behind us, or fails fast.
 *
 * NOTE: This file is opted-out of transaction isolation because the
 * concurrent-upsert test fires 10 concurrent calls — an inner subtransaction
 * failure would abort the outer test-level transaction, making the subsequent
 * SELECT fail with "current transaction is aborted". Uses getSharedTestDb()
 * + manual cleanupTeam() instead.
 */
describe('upsertCollectionPermission() — atomic upsert (F-02-008)', () => {
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getSharedTestDb();
		const { team, user } = await seedTestTeam('cp-upsert-' + Date.now());
		teamId = team.id;
		userId = user.id;

		const col = takeFirst(
			await db
				.insert(collections)
				.values({
					teamId,
					name: 'Test Collection ' + Date.now(),
					createdById: userId,
					isRestricted: true,
				})
				.returning(),
			'collection-permissions:collection'
		);
		collectionId = col.id;
	});

	afterAll(async () => {
		await cleanupTeam(teamId);
	});

	it('inserts a new permission entry on first upsert', async () => {
		const db = getSharedTestDb();

		await upsertCollectionPermission(db, collectionId, teamId, {
			userId,
			permission: 'admin',
		});

		const perms = await getCollectionPermissions(db, collectionId, teamId);
		const userPerms = perms.filter((p) => p.userId === userId);
		expect(userPerms).toHaveLength(1);
		expect(userPerms[0]!.permission).toBe('admin');
	});

	it('replaces an existing permission entry on re-upsert (idempotent)', async () => {
		const db = getSharedTestDb();

		await upsertCollectionPermission(db, collectionId, teamId, {
			userId,
			permission: 'admin',
		});
		await upsertCollectionPermission(db, collectionId, teamId, {
			userId,
			permission: 'read_write',
		});

		const perms = await getCollectionPermissions(db, collectionId, teamId);
		const userPerms = perms.filter((p) => p.userId === userId);
		expect(userPerms).toHaveLength(1);
		expect(userPerms[0]!.permission).toBe('read_write');
	});

	it('survives concurrent upserts without losing the entry or duplicating it', async () => {
		const db = getSharedTestDb();

		// Wipe to start from a known state.
		await db
			.delete(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, collectionId),
					eq(collectionPermissions.userId, userId)
				)
			);

		// Fire 10 concurrent upserts. Pre-fix this could leave 0 or >1 rows
		// depending on interleaving. With the transaction wrap we expect
		// exactly one row remaining; either all 10 succeed serially or some
		// fail with a serialization/unique conflict — what matters is the
		// post-state.
		const concurrency = 10;
		const results = await Promise.allSettled(
			Array.from({ length: concurrency }, (_, i) =>
				upsertCollectionPermission(db, collectionId, teamId, {
					userId,
					permission: i % 2 === 0 ? 'admin' : 'read_write',
				})
			)
		);

		// At least one must have succeeded — we are not testing isolation
		// level (postgres default = read committed permits some retries),
		// only end-state consistency.
		const succeeded = results.filter((r) => r.status === 'fulfilled').length;
		expect(succeeded).toBeGreaterThan(0);

		const finalRows = await db
			.select()
			.from(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, collectionId),
					eq(collectionPermissions.userId, userId)
				)
			);

		// Atomicity invariant: post-state has exactly one row, never zero,
		// never duplicates.
		expect(finalRows).toHaveLength(1);
		expect(['admin', 'read_write']).toContain(finalRows[0]!.permission);
	});
});

describe('setCollectionRestricted() — atomic flip + auto-grant (A3-M-35)', () => {
	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getSharedTestDb();
		const { team, user } = await seedTestTeam('cp-restrict-' + Date.now());
		teamId = team.id;
		userId = user.id;
		const col = takeFirst(
			await db
				.insert(collections)
				.values({ teamId, name: 'Restrict me ' + Date.now(), createdById: userId })
				.returning(),
			'cp-restrict:collection'
		);
		collectionId = col.id;
	});

	afterAll(async () => {
		await cleanupTeam(teamId);
	});

	it('restricting auto-grants the acting user exactly one admin entry, idempotently', async () => {
		const db = getSharedTestDb();

		// Restrict twice — the second call must NOT create a duplicate permission
		// row (ON CONFLICT DO NOTHING) and must not throw on the unique violation.
		await setCollectionRestricted(db, collectionId, teamId, true, userId);
		await setCollectionRestricted(db, collectionId, teamId, true, userId);

		const [col] = await db
			.select({ isRestricted: collections.isRestricted })
			.from(collections)
			.where(eq(collections.id, collectionId));
		expect(col!.isRestricted).toBe(true);

		const perms = await db
			.select()
			.from(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, collectionId),
					eq(collectionPermissions.userId, userId)
				)
			);
		expect(perms).toHaveLength(1);
		expect(perms[0]!.permission).toBe('admin');
	});

	it('concurrent restrict calls leave exactly one auto-grant row', async () => {
		const db = getSharedTestDb();
		await db
			.delete(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, collectionId),
					eq(collectionPermissions.userId, userId)
				)
			);

		const results = await Promise.allSettled(
			Array.from({ length: 8 }, () =>
				setCollectionRestricted(db, collectionId, teamId, true, userId)
			)
		);
		expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThan(0);

		const perms = await db
			.select()
			.from(collectionPermissions)
			.where(
				and(
					eq(collectionPermissions.collectionId, collectionId),
					eq(collectionPermissions.userId, userId)
				)
			);
		expect(perms).toHaveLength(1);
	});
});
