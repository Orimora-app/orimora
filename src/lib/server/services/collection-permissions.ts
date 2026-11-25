import { eq, and, or, inArray, isNull } from 'drizzle-orm';
import { collections, collectionPermissions, users, groups } from '#lib/server/db/schema/index.ts';
import type { PermissionLevel } from '#lib/server/db/schema/permissions.ts';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
export interface CollectionPermissionEntry {
	id: string;
	collectionId: string;
	permission: PermissionLevel;
	userId: string | null;
	groupId: string | null;
	userName: string | null;
	userEmail: string | null;
	groupName: string | null;
	groupColor: string | null;
}

/**
 * Returns all permission entries for a collection (only if the collection belongs to the team).
 */
export async function getCollectionPermissions(
	db: Db,
	collectionId: string,
	teamId: string
): Promise<CollectionPermissionEntry[]> {
	const col = await db
		.select({ id: collections.id })
		.from(collections)
		.where(
			and(
				eq(collections.id, collectionId),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt)
			)
		)
		.limit(1);

	if (col.length === 0) return [];

	const rows = await db
		.select({
			id: collectionPermissions.id,
			collectionId: collectionPermissions.collectionId,
			permission: collectionPermissions.permission,
			userId: collectionPermissions.userId,
			groupId: collectionPermissions.groupId,
			userName: users.name,
			userEmail: users.email,
			groupName: groups.name,
			groupColor: groups.color,
		})
		.from(collectionPermissions)
		.leftJoin(users, eq(collectionPermissions.userId, users.id))
		.leftJoin(groups, eq(collectionPermissions.groupId, groups.id))
		.where(eq(collectionPermissions.collectionId, collectionId));

	return rows as CollectionPermissionEntry[];
}

/**
 * Toggles the `is_restricted` flag on a collection.
 *
 * When activating restrictions (restricted = true), the acting user is automatically
 * added as an `admin` entry so they don't lose access.
 */
export async function setCollectionRestricted(
	db: Db,
	collectionId: string,
	teamId: string,
	restricted: boolean,
	actingUserId: string
): Promise<void> {
	// A3-M-35: the restriction flip + the auto-grant of the acting user were two
	// separate writes — a failure between them could leave a collection flagged
	// restricted with NO permitted user (locked out for everyone). Make them one
	// transaction, and replace the select-then-insert auto-grant with an
	// ON CONFLICT upsert against `collection_perm_user_unique` (no race / no 500).
	await db.transaction(async (tx) => {
		const col = await tx
			.select({ id: collections.id })
			.from(collections)
			.where(
				and(
					eq(collections.id, collectionId),
					eq(collections.teamId, teamId),
					isNull(collections.deletedAt)
				)
			)
			.limit(1);

		if (col.length === 0) return;

		await tx
			.update(collections)
			.set({ isRestricted: restricted, updatedAt: new Date() })
			.where(and(eq(collections.id, collectionId), eq(collections.teamId, teamId)));

		if (restricted) {
			await tx
				.insert(collectionPermissions)
				.values({ collectionId, teamId, userId: actingUserId, permission: 'admin' })
				.onConflictDoNothing();
		}
	});
}

export interface UpsertCollectionPermissionInput {
	userId?: string;
	groupId?: string;
	permission: PermissionLevel;
}

/**
 * Adds or updates a single permission entry (user xor group) for a collection.
 *
 * Uses DELETE + INSERT inside a transaction instead of ON CONFLICT DO UPDATE
 * because the unique indexes are partial (WHERE user_id IS NOT NULL /
 * WHERE group_id IS NOT NULL), which Drizzle cannot reliably target in
 * `onConflictDoUpdate`. The transaction guarantees atomicity against parallel
 * upserts on the same `(collection, user|group)` pair (F-02-008): without it,
 * two concurrent requests can race between DELETE and INSERT, leaving either
 * no row or a duplicate.
 */
export async function upsertCollectionPermission(
	db: Db,
	collectionId: string,
	teamId: string,
	input: UpsertCollectionPermissionInput
): Promise<void> {
	if (!input.userId && !input.groupId) return;

	const deleteCondition = input.userId
		? and(
				eq(collectionPermissions.collectionId, collectionId),
				eq(collectionPermissions.teamId, teamId),
				eq(collectionPermissions.userId, input.userId!)
			)
		: and(
				eq(collectionPermissions.collectionId, collectionId),
				eq(collectionPermissions.teamId, teamId),
				eq(collectionPermissions.groupId, input.groupId!)
			);

	await db.transaction(async (tx) => {
		await tx.delete(collectionPermissions).where(deleteCondition);
		await tx.insert(collectionPermissions).values({
			collectionId,
			teamId,
			userId: input.userId ?? null,
			groupId: input.groupId ?? null,
			permission: input.permission,
		});
	});
}

/**
 * Removes a single permission entry, scoped to the team for safety.
 */
export async function removeCollectionPermission(
	db: Db,
	permissionId: string,
	collectionId: string,
	teamId: string
): Promise<void> {
	await db
		.delete(collectionPermissions)
		.where(
			and(
				eq(collectionPermissions.id, permissionId),
				eq(collectionPermissions.collectionId, collectionId),
				eq(collectionPermissions.teamId, teamId)
			)
		);
}

/**
 * Checks whether the user has any access to a restricted collection (direct or via group).
 * System admins bypass this check (handled at call site).
 */
export async function userHasCollectionAccess(
	db: Db,
	collectionId: string,
	userId: string,
	groupIds: string[]
): Promise<boolean> {
	const conditions = [eq(collectionPermissions.userId, userId)];
	if (groupIds.length > 0) {
		conditions.push(inArray(collectionPermissions.groupId, groupIds));
	}

	const rows = await db
		.select({ id: collectionPermissions.id })
		.from(collectionPermissions)
		.where(and(eq(collectionPermissions.collectionId, collectionId), or(...conditions)))
		.limit(1);

	return rows.length > 0;
}
