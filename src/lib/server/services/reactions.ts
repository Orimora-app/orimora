import { eq, and } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../db';
import { reactions } from '../db/schema';

export const toggleReactionSchema = z.object({
	commentId: z.string().uuid(),
	emoji: z.string().min(1).max(32),
});

/**
 * Lists all reactions for a comment.
 */
export async function listReactions(db: DbOrTx, commentId: string) {
	return db
		.select()
		.from(reactions)
		.where(eq(reactions.commentId, commentId))
		.orderBy(reactions.createdAt);
}

/**
 * Toggles a reaction: adds if not present, removes if present.
 * Returns `{ added: true }` (reaction now present) or `{ added: false }` (removed).
 *
 * M-5: the previous SELECT-then-DELETE-or-INSERT was racy — two concurrent
 * "add" calls both saw no row and both INSERTed; the loser hit the
 * `reactions_unique_per_user` constraint and surfaced as a 500. This version is
 * idempotent and constraint-safe with no SELECT:
 *   1. DELETE … RETURNING — if a row existed, it is removed (toggle off).
 *   2. Otherwise INSERT … ON CONFLICT DO NOTHING — a concurrent insert that
 *      already created the row is treated as success (reaction is present).
 */
export async function toggleReaction(
	db: DbOrTx,
	teamId: string,
	userId: string,
	commentId: string,
	emoji: string
): Promise<{ added: boolean }> {
	const deleted = await db
		.delete(reactions)
		.where(
			and(
				eq(reactions.commentId, commentId),
				eq(reactions.userId, userId),
				eq(reactions.emoji, emoji)
			)
		)
		.returning({ id: reactions.id });

	if (deleted.length > 0) {
		return { added: false };
	}

	await db.insert(reactions).values({ commentId, userId, teamId, emoji }).onConflictDoNothing();
	return { added: true };
}
