import { eq, and, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { firstRowOrThrow, type DbOrTx } from '#lib/server/db/index.ts';
import { comments, documents, users } from '../db/schema';
import {
	assertResourceAccess,
	assertDocumentReadable,
	AccessDeniedError,
	type ServiceActor,
} from './access-control';

export const createCommentSchema = z.object({
	documentId: z.string().uuid(),
	content: z.string().min(1).max(10000),
	parentCommentId: z.string().uuid().optional(),
	commentId: z.string().uuid().optional(),
});

export const updateCommentSchema = z.object({
	id: z.string().uuid(),
	content: z.string().min(1).max(10000),
});

/**
 * Lists all comments (root + replies) for a document, ordered chronologically.
 *
 * ADR 0003: actor needs `read` access to the parent document. The pre-existing
 * `eq(comments.teamId, teamId)` filter is kept as defense-in-depth.
 *
 * A3-I-1: reading is gated by the restricted-collection-aware read model
 * (`assertDocumentReadable`), NOT the strict per-resource ACL grant check used
 * by the write paths. `assertResourceAccess('read')` demanded an explicit grant
 * (or ownership) even on UNRESTRICTED collections — which are team-readable by
 * default — and so wrongly hid comment threads from team members who can in fact
 * open the document. Both deny with NOT_FOUND, so there is no enumeration leak.
 *
 * F-05-003: tombstoned root comments (`deletedAt IS NOT NULL`) are returned so
 * the thread structure stays visible to reply authors, but with `content`
 * replaced by a placeholder string (already persisted) and `deletedAt` populated
 * so the UI can render a "deleted" badge.
 */
export async function listComments(db: DbOrTx, actor: ServiceActor, documentId: string) {
	const [doc] = await db
		.select({
			id: documents.id,
			collectionId: documents.collectionId,
			createdById: documents.createdById,
		})
		.from(documents)
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, actor.teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	// A team-scoped miss (or a trashed document) is indistinguishable from
	// "no read access" (NOT_FOUND) — SDL-20: don't list comments on trashed docs.
	if (!doc) throw new AccessDeniedError('NOT_FOUND', { kind: 'document', id: documentId });
	await assertDocumentReadable(db, actor, doc);

	const rows = await db
		.select({
			id: comments.id,
			documentId: comments.documentId,
			parentCommentId: comments.parentCommentId,
			content: comments.content,
			resolvedAt: comments.resolvedAt,
			resolvedById: comments.resolvedById,
			deletedAt: comments.deletedAt,
			createdAt: comments.createdAt,
			updatedAt: comments.updatedAt,
			createdById: comments.createdById,
			authorName: users.name,
			authorEmail: users.email,
		})
		.from(comments)
		.innerJoin(users, eq(comments.createdById, users.id))
		.where(and(eq(comments.documentId, documentId), eq(comments.teamId, actor.teamId)))
		.orderBy(comments.createdAt);

	return rows;
}

/**
 * Placeholder content for tombstoned root comments (F-05-003). The literal
 * string is locale-agnostic and matched in tests — the UI renders a translated
 * label based on `deletedAt`, not on this string.
 */
export const DELETED_COMMENT_PLACEHOLDER = '[deleted]';

/**
 * Creates a new comment (root or reply) on a document.
 *
 * ADR 0003: actor needs `write` access to the parent document — commenting
 * mutates the document's discussion thread (notifications, mentions). The
 * `document.create` capability is the general write-cap (matches behaviour of
 * `saveDocumentContent`, `togglePublish`, etc.).
 *
 * `teamId` and `createdById` are taken from the actor (closes any spoofing via
 * route params). `commentId` is allowed for client-generated UUIDs (Yjs/MCP
 * idempotency) but kept inside `actor.teamId`.
 */
export async function createComment(
	db: DbOrTx,
	actor: ServiceActor,
	data: { documentId: string; content: string; parentCommentId?: string; commentId?: string }
) {
	await assertResourceAccess(db, actor, { kind: 'document', id: data.documentId }, 'write', {
		capability: 'document.create',
	});

	const row = firstRowOrThrow(
		await db
			.insert(comments)
			.values({
				...(data.commentId ? { id: data.commentId } : {}),
				documentId: data.documentId,
				teamId: actor.teamId,
				createdById: actor.userId,
				content: data.content,
				parentCommentId: data.parentCommentId ?? null,
			})
			.returning(),
		'createComment'
	);
	return row;
}

/**
 * Updates a comment's content. Only the original author may edit — admins
 * intentionally cannot rewrite other people's words (audit-trail integrity).
 *
 * ADR 0003: this is a per-row authorship check, not an ACL decision, so we
 * load the comment and verify `teamId + createdById` directly rather than
 * routing through `assertResourceAccess` (which expects a Resource with an
 * owner concept; comments inherit their team via the parent doc).
 */
export async function updateComment(
	db: DbOrTx,
	actor: ServiceActor,
	commentId: string,
	content: string
) {
	const [existing] = await db
		.select({
			createdById: comments.createdById,
			teamId: comments.teamId,
			deletedAt: comments.deletedAt,
		})
		.from(comments)
		.where(eq(comments.id, commentId))
		.limit(1);

	if (!existing) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'document', id: commentId });
	}
	if (existing.teamId !== actor.teamId) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'document', id: commentId });
	}
	if (existing.createdById !== actor.userId) {
		throw new AccessDeniedError('NO_PERMISSION', { kind: 'document', id: commentId });
	}
	// F-05-003: tombstoned comments cannot be edited back into existence.
	if (existing.deletedAt !== null) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'document', id: commentId });
	}

	const [row] = await db
		.update(comments)
		.set({ content, updatedAt: new Date() })
		.where(
			and(
				eq(comments.id, commentId),
				eq(comments.teamId, actor.teamId),
				eq(comments.createdById, actor.userId),
				isNull(comments.deletedAt)
			)
		)
		.returning();
	return row ?? null;
}

/**
 * Deletes a comment.
 *
 * Owner-bypass: the original author may always delete their own comment.
 * Admin-path: actors with `comment.delete_any` cap may delete any comment in
 * their team. Cross-team deletes are always rejected (closes F-03-003).
 *
 * F-05-003: root comments with at least one reply are TOMBSTONED instead of
 * physically deleted. Without this, the cascading FK on `parent_comment_id`
 * would erase replies authored by other users, overriding their right to
 * keep their own content (GDPR Art. 17 by author A must not cascade onto
 * authors B/C/D). The tombstone replaces `content` with a placeholder, sets
 * `deletedAt`, and leaves the row in place so reply authorship survives.
 *
 * Reply comments and reply-less root comments are still hard-deleted.
 *
 * Returns `true` when a row was deleted OR tombstoned.
 */
export async function deleteComment(
	db: DbOrTx,
	actor: ServiceActor,
	commentId: string
): Promise<boolean> {
	const [existing] = await db
		.select({
			createdById: comments.createdById,
			teamId: comments.teamId,
			parentCommentId: comments.parentCommentId,
			deletedAt: comments.deletedAt,
		})
		.from(comments)
		.where(eq(comments.id, commentId))
		.limit(1);

	if (!existing || existing.teamId !== actor.teamId) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'document', id: commentId });
	}

	const isOwner = existing.createdById === actor.userId;
	if (!isOwner && !actor.isSystemAdmin && !actor.capabilities.has('comment.delete_any')) {
		throw new AccessDeniedError(
			'NO_CAPABILITY',
			{ kind: 'document', id: commentId },
			{
				capability: 'comment.delete_any',
			}
		);
	}

	// Already tombstoned — idempotent success.
	if (existing.deletedAt !== null) return true;

	const isRoot = existing.parentCommentId === null;
	if (isRoot) {
		// Probe for any reply. We only need to know "exists" — a single LIMIT 1
		// read is cheap and avoids the cost of a COUNT(*).
		const [reply] = await db
			.select({ id: comments.id })
			.from(comments)
			.where(
				and(
					eq(comments.parentCommentId, commentId),
					eq(comments.teamId, actor.teamId),
					isNull(comments.deletedAt)
				)
			)
			.limit(1);

		if (reply) {
			const tombstoned = await db
				.update(comments)
				.set({
					content: DELETED_COMMENT_PLACEHOLDER,
					deletedAt: new Date(),
					updatedAt: new Date(),
				})
				.where(and(eq(comments.id, commentId), eq(comments.teamId, actor.teamId)))
				.returning({ id: comments.id });
			return tombstoned.length > 0;
		}
	}

	const result = await db
		.delete(comments)
		.where(and(eq(comments.id, commentId), eq(comments.teamId, actor.teamId)))
		.returning({ id: comments.id });
	return result.length > 0;
}

/**
 * Resolves a root-level thread (`parentCommentId IS NULL`).
 *
 * ADR 0003: thread moderation requires `write` access to the parent document
 * (closes F-03-025). `resolvedById` is taken from `actor.userId` (closes any
 * spoofing via route params).
 */
export async function resolveThread(db: DbOrTx, actor: ServiceActor, commentId: string) {
	await assertCommentThreadAccess(db, actor, commentId);

	const [row] = await db
		.update(comments)
		.set({ resolvedAt: new Date(), resolvedById: actor.userId })
		.where(
			and(
				eq(comments.id, commentId),
				eq(comments.teamId, actor.teamId),
				isNull(comments.parentCommentId)
			)
		)
		.returning();
	return row ?? null;
}

/**
 * Un-resolves a root-level thread. Same gates as `resolveThread`.
 */
export async function unresolveThread(db: DbOrTx, actor: ServiceActor, commentId: string) {
	await assertCommentThreadAccess(db, actor, commentId);

	const [row] = await db
		.update(comments)
		.set({ resolvedAt: null, resolvedById: null })
		.where(
			and(
				eq(comments.id, commentId),
				eq(comments.teamId, actor.teamId),
				isNull(comments.parentCommentId)
			)
		)
		.returning();
	return row ?? null;
}

// ── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Loads the parent doc for a thread and runs the ADR-0003 access gate
 * (`write` + `document.create` cap). Throws `AccessDeniedError NOT_FOUND` for
 * cross-team or non-existent comments, and the usual NO_PERMISSION /
 * NO_CAPABILITY for ACL/cap mismatches. Also rejects replies (only roots can
 * be resolved).
 */
async function assertCommentThreadAccess(
	db: DbOrTx,
	actor: ServiceActor,
	commentId: string
): Promise<void> {
	const [row] = await db
		.select({
			documentId: comments.documentId,
			teamId: comments.teamId,
			parentCommentId: comments.parentCommentId,
		})
		.from(comments)
		.where(eq(comments.id, commentId))
		.limit(1);

	if (!row || row.teamId !== actor.teamId || row.parentCommentId !== null) {
		throw new AccessDeniedError('NOT_FOUND', { kind: 'document', id: commentId });
	}

	await assertResourceAccess(db, actor, { kind: 'document', id: row.documentId }, 'write', {
		capability: 'document.create',
	});
}
