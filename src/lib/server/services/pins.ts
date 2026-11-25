import { pins, documents } from '#lib/server/db/schema/index.ts';
import { eq, and, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { canReadDocument, type ReadAccessContext } from './access-control';

export interface PinnedDocument {
	pinId: string;
	id: string;
	title: string;
	emoji: string | null;
}

export async function listPins(
	db: DbOrTx,
	userId: string,
	teamId: string
): Promise<PinnedDocument[]> {
	const rows = await db
		.select({
			pinId: pins.id,
			id: documents.id,
			title: documents.title,
			emoji: documents.emoji,
		})
		.from(pins)
		.innerJoin(documents, and(eq(pins.documentId, documents.id), eq(documents.teamId, teamId)))
		.where(and(eq(pins.userId, userId), eq(pins.teamId, teamId)))
		.orderBy(pins.createdAt);

	return rows;
}

export async function createPin(
	db: DbOrTx,
	access: ReadAccessContext,
	documentId: string
): Promise<{ id: string } | null> {
	// A3-L-10: confirm the actor can READ the document, not merely that it exists
	// in the team — otherwise pinning a restricted-collection doc the actor was
	// excluded from succeeds/fails distinguishably, an existence oracle. A
	// not-readable doc returns the same `null` (→ 404) as a missing one.
	const doc = await db.query.documents.findFirst({
		where: and(
			eq(documents.id, documentId),
			eq(documents.teamId, access.teamId),
			isNull(documents.deletedAt)
		),
		columns: { id: true, collectionId: true, createdById: true },
	});
	if (!doc || !(await canReadDocument(db, access, doc))) return null;

	const [pin] = await db
		.insert(pins)
		.values({ userId: access.userId, documentId, teamId: access.teamId })
		.onConflictDoNothing()
		.returning({ id: pins.id });

	return pin ?? null;
}

export async function deletePin(
	db: DbOrTx,
	userId: string,
	documentId: string,
	teamId: string
): Promise<boolean> {
	const result = await db
		.delete(pins)
		.where(
			and(eq(pins.userId, userId), eq(pins.documentId, documentId), eq(pins.teamId, teamId))
		)
		.returning({ id: pins.id });

	return result.length > 0;
}

export async function isPinned(db: DbOrTx, userId: string, documentId: string): Promise<boolean> {
	const row = await db.query.pins.findFirst({
		where: and(eq(pins.userId, userId), eq(pins.documentId, documentId)),
		columns: { id: true },
	});
	return row !== undefined;
}
