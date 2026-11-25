import { sql } from 'drizzle-orm';
import { documentViews, documents, collections } from '#lib/server/db/schema/index.ts';
import { eq, and, desc } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { resolveDocumentReadFilter, type ReadAccessContext } from './access-control';

/**
 * Upserts a view record: inserts or updates viewedAt for this user+document.
 * Rate-limited to one DB write per 5 minutes (client can call on every page load).
 */
export async function trackDocumentView(
	db: DbOrTx,
	userId: string,
	documentId: string,
	teamId: string
): Promise<void> {
	await db
		.insert(documentViews)
		.values({ userId, documentId, teamId, viewedAt: new Date() })
		.onConflictDoUpdate({
			target: [documentViews.userId, documentViews.documentId],
			set: { viewedAt: sql`excluded.viewed_at` },
			// Only update if more than 5 minutes have passed to reduce write amplification
			setWhere: sql`document_views.viewed_at < now() - interval '5 minutes'`,
		});
}

export interface RecentDocument {
	id: string;
	title: string;
	emoji: string | null;
	collectionId: string | null;
	collectionName: string | null;
	viewedAt: Date;
}

/** Returns the N most recently viewed documents for a user. */
export async function getRecentDocuments(
	db: DbOrTx,
	userId: string,
	teamId: string,
	limit = 10,
	access?: ReadAccessContext
): Promise<RecentDocument[]> {
	// A3-M-20: re-gate the view history — a document viewed earlier and since
	// moved into a restricted collection must drop out of the recent list for a
	// member who no longer has access.
	const accessFilter = await resolveDocumentReadFilter(db, access);
	return db
		.select({
			id: documents.id,
			title: documents.title,
			emoji: documents.emoji,
			collectionId: documents.collectionId,
			collectionName: collections.name,
			viewedAt: documentViews.viewedAt,
		})
		.from(documentViews)
		.innerJoin(
			documents,
			and(eq(documentViews.documentId, documents.id), eq(documents.teamId, teamId))
		)
		.leftJoin(collections, eq(documents.collectionId, collections.id))
		.where(
			and(
				eq(documentViews.userId, userId),
				eq(documentViews.teamId, teamId),
				// Exclude trashed/archived documents
				sql`${documents.deletedAt} IS NULL`,
				sql`${documents.archivedAt} IS NULL`,
				accessFilter
			)
		)
		.orderBy(desc(documentViews.viewedAt))
		.limit(limit);
}
