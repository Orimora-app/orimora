import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok, parseQuery } from '$lib/server/api-helpers';
import { documentRevisions, users } from '$lib/server/db/schema';
import { findDocument } from '$lib/server/services/documents';
import { canReadDocument } from '$lib/server/services/access-control';
import { error } from '@sveltejs/kit';
import { eq, and, desc } from 'drizzle-orm';
import { z } from 'zod';

const querySchema = z.object({ id: z.string().uuid() });

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const db = event.locals.db;
	const { id: documentId } = parseQuery(event, querySchema);

	// A3-M-16: gate restricted-collection reads — revision metadata (titles,
	// authors, timestamps) must not leak to a member excluded from the doc.
	const doc = await findDocument(db, documentId, user.teamId);
	if (!doc) throw error(404, 'Document not found');
	const readable = await canReadDocument(
		db,
		{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		doc
	);
	if (!readable) throw error(404, 'Document not found');

	const revisions = await db
		.select({
			id: documentRevisions.id,
			revision: documentRevisions.revision,
			title: documentRevisions.title,
			createdAt: documentRevisions.createdAt,
			createdById: documentRevisions.createdById,
			authorName: users.name,
		})
		.from(documentRevisions)
		.leftJoin(users, eq(documentRevisions.createdById, users.id))
		.where(
			and(
				eq(documentRevisions.documentId, documentId),
				eq(documentRevisions.teamId, user.teamId)
			)
		)
		.orderBy(desc(documentRevisions.revision))
		.limit(50);

	return ok(revisions);
};
