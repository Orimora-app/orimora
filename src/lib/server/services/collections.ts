import { eq, and, isNull, isNotNull, asc, sql, or, inArray } from 'drizzle-orm';
import { collections, collectionPermissions, documents } from '#lib/server/db/schema/index.ts';

import { firstRowOrThrow, type DbOrTx as Db } from '#lib/server/db/index.ts';
import { DomainError } from '#lib/server/errors.ts';
import { getUserGroupIds } from '#lib/server/services/groups.ts';
export interface ListCollectionsOptions {
	/** Current user's ID — used to filter restricted collections. */
	userId?: string;
	/** Group IDs the user belongs to — used to filter restricted collections. */
	groupIds?: string[];
	/** System admins bypass access filters. */
	isSystemAdmin?: boolean;
}

export interface CreateCollectionInput {
	name: string;
	description?: string;
	icon?: string;
	color?: string;
	teamId: string;
	createdById: string;
}

export interface UpdateCollectionInput {
	name?: string;
	description?: string | null;
	icon?: string | null;
	color?: string | null;
}

/**
 * Returns all non-deleted, non-archived collections for a team, ordered by sortOrder then name.
 *
 * Restricted collections are filtered out unless the user has an explicit permission entry
 * (direct or via one of their groups) or is a system admin.
 */
export async function listCollections(db: Db, teamId: string, opts: ListCollectionsOptions = {}) {
	const { userId, groupIds = [], isSystemAdmin = false } = opts;

	if (userId && !isSystemAdmin) {
		// Filter: unrestricted OR (restricted AND has permission)
		const accessConditions = [eq(collectionPermissions.userId, userId)];
		if (groupIds.length > 0) {
			accessConditions.push(inArray(collectionPermissions.groupId, groupIds));
		}

		return db
			.selectDistinct({
				id: collections.id,
				name: collections.name,
				description: collections.description,
				icon: collections.icon,
				color: collections.color,
				teamId: collections.teamId,
				createdById: collections.createdById,
				sortOrder: collections.sortOrder,
				isRestricted: collections.isRestricted,
				maintenanceExempt: collections.maintenanceExempt,
				archivedAt: collections.archivedAt,
				deletedAt: collections.deletedAt,
				createdAt: collections.createdAt,
				updatedAt: collections.updatedAt,
			})
			.from(collections)
			.leftJoin(
				collectionPermissions,
				and(eq(collectionPermissions.collectionId, collections.id), or(...accessConditions))
			)
			.where(
				and(
					eq(collections.teamId, teamId),
					isNull(collections.deletedAt),
					isNull(collections.archivedAt),
					or(
						// Collection is open to everyone
						sql`${collections.isRestricted} = false`,
						// Collection is restricted but user has explicit access
						sql`${collectionPermissions.id} IS NOT NULL`
					)
				)
			)
			.orderBy(asc(collections.sortOrder), asc(collections.name));
	}

	// No user context or system admin → return all (admin UIs, migration tasks, etc.)
	return db
		.select()
		.from(collections)
		.where(
			and(
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt),
				isNull(collections.archivedAt)
			)
		)
		.orderBy(asc(collections.sortOrder), asc(collections.name));
}

/**
 * The collections `reader` may see: every open one, plus the restricted ones
 * they were given (directly or through a group). The list for anything that is
 * not an admin surface. An API key acts as its owner, so key-authenticated
 * listings pass the owner here; a collection's name is not shown to someone
 * who was excluded from it.
 */
export async function listCollectionsVisibleTo(
	db: Db,
	reader: { userId: string; teamId: string; isSystemAdmin: boolean }
) {
	if (reader.isSystemAdmin) return listCollections(db, reader.teamId);
	const groupIds = await getUserGroupIds(db, reader.userId, reader.teamId);
	return listCollections(db, reader.teamId, { userId: reader.userId, groupIds });
}

/**
 * Returns all archived (but non-deleted) collections for a team.
 */
export async function listArchivedCollections(db: Db, teamId: string) {
	return db
		.select()
		.from(collections)
		.where(
			and(
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt),
				isNotNull(collections.archivedAt)
			)
		)
		.orderBy(asc(collections.name));
}

/**
 * Finds a single collection by ID, scoped to a team.
 */
export async function findCollection(db: Db, id: string, teamId: string) {
	const [collection] = await db
		.select()
		.from(collections)
		.where(
			and(
				eq(collections.id, id),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt)
			)
		)
		.limit(1);
	return collection ?? null;
}

/**
 * Creates a new collection for a team.
 */
export async function createCollection(db: Db, input: CreateCollectionInput) {
	return firstRowOrThrow(
		await db.insert(collections).values(input).returning(),
		'createCollection'
	);
}

/**
 * Updates collection metadata. Returns null if not found.
 */
export async function updateCollection(
	db: Db,
	id: string,
	teamId: string,
	input: UpdateCollectionInput
) {
	const [updated] = await db
		.update(collections)
		.set({ ...input, updatedAt: new Date() })
		.where(
			and(
				eq(collections.id, id),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt)
			)
		)
		.returning();
	return updated ?? null;
}

/**
 * Takes a collection out of the maintenance rating ("no maintenance") or puts
 * it back. Returns the value before and after so the caller can audit a real
 * change, or null when the collection is not in this team.
 */
export async function setCollectionMaintenanceExempt(
	db: Db,
	id: string,
	teamId: string,
	exempt: boolean
): Promise<{ previousExempt: boolean; exempt: boolean } | null> {
	return db.transaction(async (tx) => {
		const [current] = await tx
			.select({ maintenanceExempt: collections.maintenanceExempt })
			.from(collections)
			.where(
				and(
					eq(collections.id, id),
					eq(collections.teamId, teamId),
					isNull(collections.deletedAt)
				)
			)
			.limit(1)
			.for('update');
		if (!current) return null;
		if (current.maintenanceExempt !== exempt) {
			await tx
				.update(collections)
				.set({ maintenanceExempt: exempt, updatedAt: new Date() })
				.where(and(eq(collections.id, id), eq(collections.teamId, teamId)));
		}
		return { previousExempt: current.maintenanceExempt, exempt };
	});
}

/**
 * A restricted collection that still holds documents cannot be deleted:
 * detaching them would make them readable for the whole team (AK-I-1).
 */
export class RestrictedCollectionNotEmptyError extends DomainError {
	constructor() {
		super(
			'A restricted collection must be empty before it can be deleted. Move its documents (including those in the trash) or lift the restriction first.'
		);
	}
}

/**
 * Soft-deletes a collection and detaches its documents: they remain, without a
 * collection. A deleted collection therefore never holds documents, so nothing
 * stays reachable through it (AK-I-1).
 *
 * Documents without a collection are readable for the whole team. Detaching
 * the documents of a restricted collection would widen their audience, so a
 * restricted collection is only deleted when no document refers to it, trashed
 * and archived ones included (a restored document must not surface team-wide).
 * Throws {@link RestrictedCollectionNotEmptyError} otherwise.
 *
 * Returns null if the collection does not exist or is already deleted.
 */
export async function deleteCollection(db: Db, id: string, teamId: string) {
	return db.transaction(async (tx) => {
		const [collection] = await tx
			.select({ isRestricted: collections.isRestricted })
			.from(collections)
			.where(
				and(
					eq(collections.id, id),
					eq(collections.teamId, teamId),
					isNull(collections.deletedAt)
				)
			)
			.limit(1)
			.for('update');
		if (!collection) return null;

		const inCollection = and(eq(documents.collectionId, id), eq(documents.teamId, teamId));
		if (collection.isRestricted) {
			const [held] = await tx
				.select({ id: documents.id })
				.from(documents)
				.where(inCollection)
				.limit(1);
			if (held) throw new RestrictedCollectionNotEmptyError();
		}

		const now = new Date();
		const [deleted] = await tx
			.update(collections)
			.set({ deletedAt: now, updatedAt: now })
			.where(and(eq(collections.id, id), eq(collections.teamId, teamId)))
			.returning();
		await tx.update(documents).set({ collectionId: null, updatedAt: now }).where(inCollection);
		return deleted ?? null;
	});
}

/**
 * Archives a collection (hides from main sidebar without deleting).
 */
export async function archiveCollection(db: Db, id: string, teamId: string) {
	const [archived] = await db
		.update(collections)
		.set({ archivedAt: new Date(), updatedAt: new Date() })
		.where(
			and(
				eq(collections.id, id),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt),
				isNull(collections.archivedAt)
			)
		)
		.returning();
	return archived ?? null;
}

/**
 * Unarchives a collection.
 */
export async function unarchiveCollection(db: Db, id: string, teamId: string) {
	const [unarchived] = await db
		.update(collections)
		.set({ archivedAt: null, updatedAt: new Date() })
		.where(
			and(
				eq(collections.id, id),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt),
				isNotNull(collections.archivedAt)
			)
		)
		.returning();
	return unarchived ?? null;
}

/**
 * Updates sort orders for a list of collections in a single batch.
 * Accepts an array of { id, sortOrder } pairs.
 */
export async function reorderCollections(
	db: Db,
	teamId: string,
	items: Array<{ id: string; sortOrder: number }>
): Promise<void> {
	if (items.length === 0) return;

	// Build a VALUES list and do a single UPDATE … FROM
	await db.execute(sql`
		UPDATE collections AS c
		SET sort_order = v.sort_order,
		    updated_at = now()
		FROM (VALUES ${sql.join(
			items.map((item) => sql`(${item.id}::uuid, ${item.sortOrder}::int)`),
			sql`, `
		)}) AS v(id, sort_order)
		WHERE c.id = v.id
		  AND c.team_id = ${teamId}
		  AND c.deleted_at IS NULL
	`);
}
