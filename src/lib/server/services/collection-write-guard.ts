import { and, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { collections, users } from '#lib/server/db/schema/index.ts';
import { AccessDeniedError } from './access-control';
import { getEffectiveCollectionPermission } from './permissions';

/**
 * OC-6 (A7, design doc 2026-08-13): write gate for the TARGET collection of a
 * document create. `createDocument` predates the actor-taking service
 * convention — its input carries only `(createdById, teamId)` — so this
 * focused variant re-derives the decision `assertResourceAccess` would make
 * for `write` on the collection: system admin → collection owner → effective
 * ACL / open-collection team default at `read_write` or better.
 *
 * Fail-closed on both axes: a foreign-team or missing collection surfaces
 * NOT_FOUND (no enumeration — this also closes the cross-team reference
 * vector behind OC-5 at its source), an insufficient level NO_PERMISSION.
 * Capability gating (`document.create`) stays at the route boundary, where it
 * already lives for every create surface.
 */
export async function assertCollectionWritableFor(
	db: DbOrTx,
	userId: string,
	teamId: string,
	collectionId: string
): Promise<void> {
	// Team scoping comes FIRST, before any bypass: a cross-team collection
	// reference is invalid data, not a permission question — even a system
	// admin must not mint documents pointing into another team (OC-5 vector).
	// `deletedAt` filtered on purpose (unlike the READ resolver's continuity
	// rule): creating INTO a trashed collection is invalid — same NOT_FOUND as
	// a missing one, matching createDocument's template-default validation.
	const [col] = await db
		.select({ createdById: collections.createdById })
		.from(collections)
		.where(
			and(
				eq(collections.id, collectionId),
				eq(collections.teamId, teamId),
				isNull(collections.deletedAt)
			)
		)
		.limit(1);
	if (!col) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'collection', id: collectionId });
	}
	if (col.createdById !== null && col.createdById === userId) return;

	const [creator] = await db
		.select({ isSystemAdmin: users.isSystemAdmin })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (creator?.isSystemAdmin) return;

	const permission = await getEffectiveCollectionPermission(db, userId, teamId, collectionId);
	if (permission === null || permission === 'read_only') {
		throw new AccessDeniedError('NO_PERMISSION', { kind: 'collection', id: collectionId });
	}
}
