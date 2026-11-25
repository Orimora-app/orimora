import { eq, and, asc, isNull } from 'drizzle-orm';
import { stars, documents } from '#lib/server/db/schema/index.ts';

import type { DbOrTx as Db } from '#lib/server/db/index.ts';
import { canReadDocument, type ReadAccessContext } from './access-control';
/**
 * Lists all starred documents for a user, newest star first.
 */
export async function listStars(db: Db, userId: string, teamId: string) {
	return db
		.select({
			id: stars.id,
			documentId: stars.documentId,
			createdAt: stars.createdAt,
			title: documents.title,
			emoji: documents.emoji,
			publishedAt: documents.publishedAt,
		})
		.from(stars)
		.innerJoin(documents, eq(stars.documentId, documents.id))
		.where(
			and(
				eq(stars.userId, userId),
				eq(stars.teamId, teamId),
				// Exclude deleted/archived docs from starred list
				eq(documents.teamId, teamId)
			)
		)
		.orderBy(asc(stars.createdAt));
}

/**
 * Checks whether a document is starred by the user.
 */
export async function isStarred(db: Db, userId: string, documentId: string): Promise<boolean> {
	const [row] = await db
		.select({ id: stars.id })
		.from(stars)
		.where(and(eq(stars.userId, userId), eq(stars.documentId, documentId)))
		.limit(1);
	return !!row;
}

/**
 * Stars a document. Idempotent.
 */
export async function createStar(db: Db, access: ReadAccessContext, documentId: string) {
	const [existing] = await db
		.select({ id: stars.id })
		.from(stars)
		.where(and(eq(stars.userId, access.userId), eq(stars.documentId, documentId)))
		.limit(1);

	if (existing) return existing;

	// A3-L-10: confirm READ access (not mere existence) before creating a star —
	// otherwise starring a restricted doc the actor can't read distinguishes its
	// existence. A missing OR not-readable doc returns null (→ 404), no oracle.
	const doc = await db.query.documents.findFirst({
		where: and(
			eq(documents.id, documentId),
			eq(documents.teamId, access.teamId),
			isNull(documents.deletedAt)
		),
		columns: { id: true, collectionId: true, createdById: true },
	});
	if (!doc || !(await canReadDocument(db, access, doc))) return null;

	const [created] = await db
		.insert(stars)
		.values({ userId: access.userId, documentId, teamId: access.teamId })
		.returning({ id: stars.id, documentId: stars.documentId });

	return created;
}

/**
 * Removes a star from a document.
 */
export async function deleteStar(db: Db, userId: string, documentId: string) {
	const [deleted] = await db
		.delete(stars)
		.where(and(eq(stars.userId, userId), eq(stars.documentId, documentId)))
		.returning({ id: stars.id });
	return deleted ?? null;
}
