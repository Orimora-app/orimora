/**
 * Writes behind the maintenance state of a document (design
 * `audit/2026-12-24-pflegezyklus-kaizen-design.md`, "Stufe 1"). The state
 * itself is computed, never stored: `#lib/maintenance-state.ts`.
 *
 * `documents.verifiedAt` is written here and nowhere else.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '#lib/server/db/index.ts';
import { documents } from '#lib/server/db/schema/index.ts';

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
