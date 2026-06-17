import { randomBytes } from 'crypto';
import { eq, and, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { firstRowOrThrow, type DbOrTx } from '../db';
import { shares, documents } from '../db/schema';
import { canReadDocument, type ReadAccessContext } from './access-control';

/**
 * Thrown by `createShare` when the target document does not exist within
 * the actor's team (cross-team-pollution defense — F-03-009). Same name as
 * the policy-layer's `AccessDeniedError` is intentionally avoided because
 * Shares are out-of-scope for ADR 0003's `assertResourceAccess` (the public
 * resolve path makes "actor"-based checks the wrong abstraction). Routes
 * map this to a generic 404 to avoid teamId enumeration via timing/HTTP-code.
 */
export class ShareDocumentNotFound extends Error {
	constructor(documentId: string) {
		super(`Share target document not found in team: ${documentId}`);
		this.name = 'ShareDocumentNotFound';
	}
}

export const createShareSchema = z.object({
	documentId: z.string().uuid(),
	includeChildDocuments: z.boolean().optional(),
});

export const updateShareSchema = z.object({
	id: z.string().uuid(),
	published: z.boolean().optional(),
	includeChildDocuments: z.boolean().optional(),
});

function generateUrlId(): string {
	return randomBytes(12).toString('base64url');
}

export async function createShare(
	db: DbOrTx,
	access: ReadAccessContext,
	documentId: string,
	includeChildDocuments = false
) {
	const { teamId, userId: createdById } = access;

	// F-03-009 — Cross-Team-Share-Pollution defense.
	//
	// Pre-fix: the only check was "does a share row already exist for
	// (documentId, teamId)?" — but `documentId` was NEVER verified to belong
	// to `teamId`. An attacker who knew (or guessed) a foreign UUID could
	// `INSERT` a share row that joined to a victim-team document, then
	// publish that victim's content via their own team's `/share/[urlId]`
	// public URL (see also `getShareByUrlId` join hardening below).
	//
	// Defense: require the document to exist within `teamId` AND not be
	// trashed. Trashed-doc share creation would be a UI surprise anyway
	// (the share would 404 on resolve until restore), so reject upfront.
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
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	if (!doc) throw new ShareDocumentNotFound(documentId);

	// H-4: the actor must be able to READ the document before exposing it on a
	// public share URL. Without this, a member could publicly publish a document
	// in a restricted collection they were deliberately excluded from. Denied
	// reads surface as the same `ShareDocumentNotFound` → generic 404 (no
	// enumeration of restricted-collection contents).
	if (!(await canReadDocument(db, access, doc))) {
		throw new ShareDocumentNotFound(documentId);
	}

	// A3-M-36: one share per (document, team) is now enforced by the
	// `shares_document_team_unique` index, so upsert via ON CONFLICT instead of a
	// racy select-then-insert. Two concurrent calls previously both passed the
	// SELECT and both INSERTed → a duplicate share row that `revoke` (updating a
	// single row) would silently leave live. ON CONFLICT DO NOTHING makes the
	// loser return nothing; we then re-select the surviving row.
	const [insertedShare] = await db
		.insert(shares)
		.values({
			documentId,
			teamId,
			createdById,
			published: true,
			includeChildDocuments,
			urlId: generateUrlId(),
		})
		.onConflictDoNothing({ target: [shares.documentId, shares.teamId] })
		.returning();

	if (insertedShare) return insertedShare;

	// Conflict: an existing/concurrent share already holds (documentId, teamId).
	const existing = await db
		.select()
		.from(shares)
		.where(and(eq(shares.documentId, documentId), eq(shares.teamId, teamId)))
		.limit(1);
	return firstRowOrThrow(existing, 'createShare');
}

export async function updateShare(
	db: DbOrTx,
	shareId: string,
	teamId: string,
	data: { published?: boolean; includeChildDocuments?: boolean }
) {
	const [row] = await db
		.update(shares)
		.set({ ...data, updatedAt: new Date() })
		.where(and(eq(shares.id, shareId), eq(shares.teamId, teamId)))
		.returning();
	return row ?? null;
}

export async function revokeShare(db: DbOrTx, shareId: string, teamId: string) {
	const result = await db
		.delete(shares)
		.where(and(eq(shares.id, shareId), eq(shares.teamId, teamId)))
		.returning({ id: shares.id });
	return result.length > 0;
}

export async function getShareByUrlId(db: DbOrTx, urlId: string) {
	// F-03-009 — public-resolve hardening.
	//
	// The schema does NOT enforce `shares.teamId === documents.teamId`
	// (independent FKs). Without this defense-in-depth WHERE-clause, a
	// corrupted share row (from a pre-fix `createShare` exploit, manual DB
	// tampering, future-bug reintroduction) would still resolve over the
	// public `/share/[urlId]` URL — leaking the victim team's document to
	// the attacker team's published share. Add `isNull(deletedAt)` so a
	// trashed document can never resurface as a "live" public share.
	const [row] = await db
		.select({
			share: shares,
			document: {
				id: documents.id,
				title: documents.title,
				content: documents.content,
				emoji: documents.emoji,
				teamId: documents.teamId,
			},
		})
		.from(shares)
		.innerJoin(
			documents,
			and(eq(shares.documentId, documents.id), eq(shares.teamId, documents.teamId))
		)
		.where(
			and(eq(shares.urlId, urlId), eq(shares.published, true), isNull(documents.deletedAt))
		)
		.limit(1);

	return row ?? null;
}

export async function getShareForDocument(db: DbOrTx, documentId: string, teamId: string) {
	const [row] = await db
		.select()
		.from(shares)
		.where(and(eq(shares.documentId, documentId), eq(shares.teamId, teamId)))
		.limit(1);
	return row ?? null;
}
