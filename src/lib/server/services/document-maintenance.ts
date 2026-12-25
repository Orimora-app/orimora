/**
 * Writes behind the maintenance state of a document (design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, "Stufe 1"). The state
 * itself is computed, never stored: `#lib/maintenance-state.ts`.
 *
 * `documents.verifiedAt` is written here and nowhere else.
 */
import { createHash } from 'node:crypto';
import { and, eq, isNull, max, sql } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documentReviews, documents, documentUpdates } from '#lib/server/db/schema/index.ts';
import { stableStringify } from '#lib/server/services/body-equality.ts';

/** How long a confirmation waits for the document row before it gives up. */
const REVIEW_LOCK_TIMEOUT = '5s';

/**
 * Who answers for a document's content. Without the maintenance cycle that is
 * its creator; `null` once that account is gone.
 */
export function responsibleUserIdOf(doc: { createdById: string | null }): string | null {
	return doc.createdById;
}

/**
 * Whether a body change confirms the document as a side effect (decision E1):
 * the content changed, and the responsible person was among those who made the
 * change in a session. Changes through an API key or OAuth client never
 * qualify, whoever owns the credential: a silent confirmation means a person
 * had the text in front of them. Callers pass only session authors.
 */
export function changeVerifies(input: {
	textChanged: boolean;
	responsibleUserId: string | null;
	sessionAuthorUserIds: readonly string[];
}): boolean {
	const { textChanged, responsibleUserId, sessionAuthorUserIds } = input;
	return (
		textChanged &&
		responsibleUserId !== null &&
		sessionAuthorUserIds.includes(responsibleUserId)
	);
}

/**
 * Sets `verifiedAt` after a change that verifies. Runs in the transaction of
 * the body commit, on the row that commit already holds locked.
 */
export async function markVerifiedByChange(
	tx: DbOrTx,
	documentId: string,
	teamId: string,
	at: Date
): Promise<void> {
	await tx
		.update(documents)
		.set({ verifiedAt: at })
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		);
}

/** What a review confirmation recorded: who confirmed which state, and when. */
export interface DocumentReviewReceipt {
	id: string;
	documentId: string;
	reviewedAt: Date;
	/** Position in the history log the confirmed state corresponds to; `null` without a log. */
	atSeq: number | null;
	contentHash: string;
	bodyVersion: number;
}

/** SHA-256 over the canonically serialised body, so key order does not change it. */
export function hashBodyContent(content: unknown): string {
	return createHash('sha256').update(stableStringify(content)).digest('hex');
}

/**
 * Records that `reviewerUserId` confirmed the document as it is stored now, and
 * moves `verifiedAt`. One transaction on the locked `documents` row, so the
 * recorded hash, body version and history position describe the same state.
 * Returns `null` for a document that is missing or in the trash.
 *
 * Access is the caller's job, and so is committing pending editor changes
 * first (`confirmDocumentReview` in the collaboration layer does both).
 */
export async function recordDocumentReview(
	db: DbOrTx,
	input: { documentId: string; teamId: string; reviewerUserId: string; at: Date }
): Promise<DocumentReviewReceipt | null> {
	const { documentId, teamId, reviewerUserId, at } = input;
	return db.transaction(async (tx) => {
		await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${REVIEW_LOCK_TIMEOUT}'`));
		// `FOR NO KEY UPDATE`, like the body commit: see its locking rules.
		const [current] = await tx
			.select({
				content: documents.content,
				bodyVersion: documents.bodyVersion,
				deletedAt: documents.deletedAt,
			})
			.from(documents)
			.where(and(eq(documents.id, documentId), eq(documents.teamId, teamId)))
			.for('no key update');
		if (!current || current.deletedAt) return null;

		const [logged] = await tx
			.select({ seq: max(documentUpdates.seq) })
			.from(documentUpdates)
			.where(
				and(eq(documentUpdates.documentId, documentId), eq(documentUpdates.teamId, teamId))
			);
		const atSeq = logged?.seq ?? null;
		const contentHash = hashBodyContent(current.content);

		const [review] = await tx
			.insert(documentReviews)
			.values({
				documentId,
				teamId,
				reviewerUserId,
				reviewedAt: at,
				atSeq,
				contentHash,
				bodyVersion: current.bodyVersion,
			})
			.returning({ id: documentReviews.id });
		if (!review) throw new Error('Review confirmation returned no row');

		await tx
			.update(documents)
			.set({ verifiedAt: at })
			.where(and(eq(documents.id, documentId), eq(documents.teamId, teamId)));

		return {
			id: review.id,
			documentId,
			reviewedAt: at,
			atSeq,
			contentHash,
			bodyVersion: current.bodyVersion,
		};
	});
}
