/**
 * Writes behind the maintenance state of a document (design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, "Stufe 1"). The state
 * itself is computed, never stored: `#lib/maintenance-state.ts`.
 *
 * `documents.verifiedAt` and `documents.unverifiedChangeAt` are written here
 * and nowhere else.
 */
import { createHash } from 'node:crypto';
import { and, desc, eq, isNull, max, sql } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import {
	collections,
	documentReviews,
	documents,
	documentUpdates,
	teams,
	users,
} from '#lib/server/db/schema/index.ts';
import {
	rateMaintenance,
	resolveHorizonDays,
	type MaintenanceState,
} from '#lib/maintenance-state.ts';
import { stableStringify } from '#lib/server/services/body-equality.ts';

/** This many confirmations in a row on an unchanged body are pointed out (decision E5). */
export const REPEATED_CONFIRMATIONS = 3;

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
		.set({ verifiedAt: at, unverifiedChangeAt: null })
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		);
}

/**
 * Notes a text change that did not verify the document: by someone else, or
 * through an API key or agent. Keeps the first such moment since `verifiedAt`.
 * Runs in the transaction of the body commit, like {@link markVerifiedByChange}.
 */
export async function markChangedWithoutVerifying(
	tx: DbOrTx,
	documentId: string,
	teamId: string,
	at: Date
): Promise<void> {
	await tx
		.update(documents)
		.set({ unverifiedChangeAt: at })
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt),
				isNull(documents.unverifiedChangeAt)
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
			.set({ verifiedAt: at, unverifiedChangeAt: null })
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

/**
 * Whether a document is left out of the rating: archived, in a collection
 * marked as exempt, or in the team's inbox or journal. Templates are not
 * documents, and documents in the trash are not read at all.
 */
export function isMaintenanceExempt(doc: {
	archivedAt: Date | null;
	collectionId: string | null;
	collectionExempt: boolean | null;
	inboxCollectionId: string | null;
	journalCollectionId: string | null;
}): boolean {
	if (doc.archivedAt !== null || doc.collectionExempt === true) return true;
	return (
		doc.collectionId !== null &&
		(doc.collectionId === doc.inboxCollectionId || doc.collectionId === doc.journalCollectionId)
	);
}

/** What rating one document takes; `undefined` when it is missing or in the trash. */
async function loadRatingRow(db: DbOrTx, documentId: string, teamId: string) {
	const [row] = await db
		.select({
			verifiedAt: documents.verifiedAt,
			unverifiedChangeAt: documents.unverifiedChangeAt,
			archivedAt: documents.archivedAt,
			collectionId: documents.collectionId,
			collectionExempt: collections.maintenanceExempt,
			teamHorizonDays: teams.maintenanceHorizonDays,
			inboxCollectionId: teams.inboxCollectionId,
			journalCollectionId: teams.journalCollectionId,
		})
		.from(documents)
		.innerJoin(teams, eq(teams.id, documents.teamId))
		.leftJoin(collections, eq(collections.id, documents.collectionId))
		.where(
			and(
				eq(documents.id, documentId),
				eq(documents.teamId, teamId),
				isNull(documents.deletedAt)
			)
		)
		.limit(1);
	return row;
}

/** What the interface needs to show and explain a document's maintenance state. */
export interface DocumentMaintenanceView {
	verifiedAt: Date;
	horizonDays: number;
	/** Not rated: archived, or in a collection that is exempt (inbox, journal, marked). */
	exempt: boolean;
	/** The text was changed after `verifiedAt` by a change that did not verify. */
	changedSinceVerified: boolean;
	/** The latest explicit confirmation; the name is `null` once the account is gone. */
	lastReview: { reviewedAt: Date; reviewerName: string | null } | null;
	/** The latest {@link REPEATED_CONFIRMATIONS} confirmations all met the same body. */
	repeatedConfirmations: boolean;
}

/**
 * The maintenance view of one document. Read access is the caller's job.
 * Returns `null` for a document that is missing or in the trash.
 */
export async function getDocumentMaintenance(
	db: DbOrTx,
	documentId: string,
	teamId: string
): Promise<DocumentMaintenanceView | null> {
	const row = await loadRatingRow(db, documentId, teamId);
	if (!row) return null;

	const reviews = await db
		.select({
			reviewedAt: documentReviews.reviewedAt,
			contentHash: documentReviews.contentHash,
			reviewerName: users.name,
		})
		.from(documentReviews)
		.leftJoin(users, eq(users.id, documentReviews.reviewerUserId))
		.where(and(eq(documentReviews.documentId, documentId), eq(documentReviews.teamId, teamId)))
		.orderBy(desc(documentReviews.reviewedAt))
		.limit(REPEATED_CONFIRMATIONS);

	const latest = reviews[0];
	return {
		verifiedAt: row.verifiedAt,
		horizonDays: resolveHorizonDays({ teamHorizonDays: row.teamHorizonDays }),
		exempt: isMaintenanceExempt(row),
		changedSinceVerified: row.unverifiedChangeAt !== null,
		lastReview: latest
			? { reviewedAt: latest.reviewedAt, reviewerName: latest.reviewerName }
			: null,
		repeatedConfirmations:
			reviews.length === REPEATED_CONFIRMATIONS &&
			reviews.every((review) => review.contentHash === latest?.contentHash),
	};
}

/** The maintenance state as the interfaces (REST v1, MCP) report it. */
export interface DocumentHealth {
	verifiedAt: Date;
	health: { state: MaintenanceState; value: number | null };
}

/**
 * The rating of one document at `now`. Read access is the caller's job.
 * Returns `null` for a document that is missing or in the trash.
 */
export async function getDocumentHealth(
	db: DbOrTx,
	documentId: string,
	teamId: string,
	now: Date
): Promise<DocumentHealth | null> {
	const row = await loadRatingRow(db, documentId, teamId);
	if (!row) return null;
	const rating = rateMaintenance({
		verifiedAt: row.verifiedAt,
		horizonDays: resolveHorizonDays({ teamHorizonDays: row.teamHorizonDays }),
		now,
		exempt: isMaintenanceExempt(row),
	});
	return { verifiedAt: row.verifiedAt, health: { state: rating.state, value: rating.value } };
}
