/**
 * Document revision history — list, single-delete, diff, and restore (M-AUDIT-1:
 * extracted from the documents.ts monolith). The throttled snapshot WRITE on a
 * content change stays in `documents.ts` (`recordContentUpdate`); this module owns
 * the read/diff/delete/restore surface. Re-exported from `services/documents.ts`
 * so existing importers are unaffected.
 */
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { documents, documentRevisions, users } from '$lib/server/db/schema';
import type { DbOrTx as Db } from '$lib/server/db';
import { tiptapJsonToPlainText } from '$lib/utils/markdown';
import {
	assertResourceAccess,
	requireDestructiveCapability,
	type ServiceActor,
} from './access-control';
import {
	diffMarkdownToInlineParts,
	diffMarkdownToLines,
	serializeRevisionSnapshotForDiff,
	type InlineDiffPart,
	type RevisionDiffLine,
} from './revision-diff';

/**
 * Deletes a single revision snapshot. The current (newest) revision is protected
 * from deletion to preserve document history continuity.
 * Returns true if deleted, false if not found or not allowed.
 *
 * ADR 0003 § 7 — write-level access on the parent document + the destructive
 * `document.delete_any` capability for non-owners. Purging revisions is
 * destructive history loss; we treat it under the same authority as deletion.
 * Closes F-03-024 (revision delete had only `requireAuth`).
 */
export async function deleteRevision(
	db: Db,
	actor: ServiceActor,
	revisionRowId: string,
	documentId: string
): Promise<boolean> {
	const access = await assertResourceAccess(
		db,
		actor,
		{ kind: 'document', id: documentId },
		'write',
		{ capability: 'document.create' }
	);
	requireDestructiveCapability(actor, access.isOwner, 'document.delete_any', {
		kind: 'document',
		id: documentId,
	});

	const [newest] = await db
		.select({ id: documentRevisions.id })
		.from(documentRevisions)
		.where(
			and(
				eq(documentRevisions.documentId, documentId),
				eq(documentRevisions.teamId, actor.teamId)
			)
		)
		.orderBy(desc(documentRevisions.createdAt))
		.limit(1);

	if (newest?.id === revisionRowId) return false;

	const [deleted] = await db
		.delete(documentRevisions)
		.where(
			and(
				eq(documentRevisions.id, revisionRowId),
				eq(documentRevisions.documentId, documentId),
				eq(documentRevisions.teamId, actor.teamId)
			)
		)
		.returning({ id: documentRevisions.id });

	return Boolean(deleted);
}

/**
 * Lists revision history for a document, newest first.
 * Joins users to resolve the editor name.
 */
export async function listRevisions(db: Db, documentId: string, teamId: string) {
	return db
		.select({
			id: documentRevisions.id,
			revision: documentRevisions.revision,
			title: documentRevisions.title,
			createdById: documentRevisions.createdById,
			authorName: users.name,
			createdAt: documentRevisions.createdAt,
		})
		.from(documentRevisions)
		.leftJoin(users, eq(documentRevisions.createdById, users.id))
		.where(
			and(eq(documentRevisions.documentId, documentId), eq(documentRevisions.teamId, teamId))
		)
		.orderBy(desc(documentRevisions.createdAt));
}

export interface RevisionDiffMeta {
	id: string;
	revision: number;
	title: string | null;
	createdAt: Date;
	authorName: string | null;
}

export type RevisionDiffView = 'lines' | 'inline';

/**
 * Builds a line or inline word diff between two stored revision snapshots (same document + team).
 */
export async function getDocumentRevisionDiff(
	db: Db,
	documentId: string,
	teamId: string,
	fromRevisionId: string,
	toRevisionId: string,
	view: RevisionDiffView = 'lines'
): Promise<
	| { lines: RevisionDiffLine[]; from: RevisionDiffMeta; to: RevisionDiffMeta }
	| {
			parts: InlineDiffPart[];
			from: RevisionDiffMeta;
			to: RevisionDiffMeta;
			/** Serialized snapshot (title + markdown/plain) for “before” column. */
			fromMarkdown: string;
			/** Serialized snapshot for “after” / current column. */
			toMarkdown: string;
	  }
	| null
> {
	const rows = await db
		.select({
			id: documentRevisions.id,
			revision: documentRevisions.revision,
			title: documentRevisions.title,
			content: documentRevisions.content,
			createdAt: documentRevisions.createdAt,
			authorName: users.name,
		})
		.from(documentRevisions)
		.leftJoin(users, eq(documentRevisions.createdById, users.id))
		.where(
			and(
				eq(documentRevisions.documentId, documentId),
				eq(documentRevisions.teamId, teamId),
				inArray(documentRevisions.id, [fromRevisionId, toRevisionId])
			)
		);

	if (rows.length !== 2) return null;

	const fromRow = rows.find((r) => r.id === fromRevisionId);
	const toRow = rows.find((r) => r.id === toRevisionId);
	if (!fromRow || !toRow) return null;

	const toMeta = (r: (typeof rows)[number]): RevisionDiffMeta => ({
		id: r.id,
		revision: r.revision,
		title: r.title,
		createdAt: r.createdAt,
		authorName: r.authorName ?? null,
	});

	const fromContent = fromRow.content as object | null;
	const toContent = toRow.content as object | null;

	const fromMd = serializeRevisionSnapshotForDiff(fromRow.title, fromContent);
	const toMd = serializeRevisionSnapshotForDiff(toRow.title, toContent);

	if (view === 'inline') {
		const parts = diffMarkdownToInlineParts(fromMd, toMd);
		return {
			parts,
			from: toMeta(fromRow),
			to: toMeta(toRow),
			fromMarkdown: fromMd,
			toMarkdown: toMd,
		};
	}

	const lines = diffMarkdownToLines(fromMd, toMd);
	return { lines, from: toMeta(fromRow), to: toMeta(toRow) };
}

/**
 * Restores live document content (and title) from a historical revision row.
 */
export async function restoreDocumentFromRevision(
	db: Db,
	documentId: string,
	revisionRowId: string,
	teamId: string,
	actorUserId: string
) {
	const [rev] = await db
		.select()
		.from(documentRevisions)
		.where(
			and(
				eq(documentRevisions.id, revisionRowId),
				eq(documentRevisions.documentId, documentId),
				eq(documentRevisions.teamId, teamId)
			)
		)
		.limit(1);

	if (!rev) return null;

	const [doc] = await db
		.select({ id: documents.id, title: documents.title })
		.from(documents)
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);

	if (!doc) return null;

	const content = (rev.content ?? {}) as object;
	const text = tiptapJsonToPlainText(content);

	const [updated] = await db
		.update(documents)
		.set({
			title: rev.title ?? doc.title,
			content,
			text,
			lastModifiedById: actorUserId,
			revision: sql`${documents.revision} + 1`,
			updatedAt: new Date(),
		})
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		)
		.returning({
			id: documents.id,
			revision: documents.revision,
			updatedAt: documents.updatedAt,
		});

	return updated ?? null;
}
