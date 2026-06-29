/**
 * Permanent document removal & trash retention (documents.ts analysis §6, step 4).
 *
 * The only place that issues a real `db.delete(documents)` (row removal, not the
 * soft-delete `deletedAt` lifecycle in documents.ts). Isolated because hard
 * deletion is irreversible and retention-sensitive: a single accidental call
 * here destroys data with no trash to restore from.
 */
import { and, eq, isNotNull, lt } from 'drizzle-orm';
import { type DbOrTx as Db } from '$lib/server/db';
import { documents } from '$lib/server/db/schema';

/**
 * Permanently deletes a document. Irreversible.
 */
export async function permanentlyDeleteDocument(db: Db, id: string, teamId: string) {
	const [deleted] = await db
		.delete(documents)
		.where(and(eq(documents.id, id), eq(documents.teamId, teamId)))
		.returning({ id: documents.id });
	return deleted ?? null;
}

/**
 * Permanently deletes ALL soft-deleted documents for a team.
 * Returns the number of documents removed.
 */
export async function emptyTrash(db: Db, teamId: string): Promise<number> {
	const deleted = await db
		.delete(documents)
		.where(and(eq(documents.teamId, teamId), isNotNull(documents.deletedAt)))
		.returning({ id: documents.id });
	return deleted.length;
}

/**
 * Permanently deletes documents that have been in the trash for more than `olderThanDays` days.
 * Intended for scheduled cleanup jobs. Returns the number of documents removed.
 */
export async function purgeExpiredTrash(db: Db, olderThanDays = 30): Promise<number> {
	const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
	const deleted = await db
		.delete(documents)
		.where(and(isNotNull(documents.deletedAt), lt(documents.deletedAt, cutoff)))
		.returning({ id: documents.id });
	return deleted.length;
}
