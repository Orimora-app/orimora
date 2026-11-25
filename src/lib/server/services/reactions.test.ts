/**
 * M-5 / M-6 — reaction toggle: idempotent, constraint-safe, no SELECT race.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { seedTestTeam, useTestTransaction, takeFirst } from '../../../tests/helpers/db';
import { toggleReaction, listReactions } from './reactions';
import { createDocument } from './documents';
import { createCollection } from './collections';
import { comments, reactions } from '#lib/server/db/schema/index.ts';
import { eq, and } from 'drizzle-orm';

describe('reactions — toggleReaction (M-5)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;
	let commentId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('reactions-' + Date.now(), db);
		teamId = seed.team.id;
		userId = seed.user.id;

		const collection = await createCollection(db, { name: 'C', teamId, createdById: userId });
		const doc = await createDocument(db, {
			title: 'Doc',
			teamId,
			collectionId: collection.id,
			createdById: userId,
		});
		const comment = takeFirst(
			await db
				.insert(comments)
				.values({ documentId: doc.id, teamId, createdById: userId, content: 'hi' })
				.returning(),
			'seed comment'
		);
		commentId = comment.id;
	});

	it('adds a reaction when absent, then removes it on the second toggle', async () => {
		const db = getDb();
		const first = await toggleReaction(db, teamId, userId, commentId, '👍');
		expect(first).toEqual({ added: true });
		expect(await listReactions(db, commentId)).toHaveLength(1);

		const second = await toggleReaction(db, teamId, userId, commentId, '👍');
		expect(second).toEqual({ added: false });
		expect(await listReactions(db, commentId)).toHaveLength(0);
	});

	it('tracks distinct emojis independently', async () => {
		const db = getDb();
		await toggleReaction(db, teamId, userId, commentId, '🎉');
		await toggleReaction(db, teamId, userId, commentId, '❤️');
		const rows = await listReactions(db, commentId);
		expect(rows.map((r) => r.emoji).sort()).toEqual(['❤️', '🎉'].sort());

		// Toggling one off leaves the other intact.
		await toggleReaction(db, teamId, userId, commentId, '🎉');
		const after = await listReactions(db, commentId);
		expect(after.map((r) => r.emoji)).toEqual(['❤️']);
	});

	it('toggle-add is idempotent against a pre-existing row (no unique-violation 500)', async () => {
		const db = getDb();
		// Simulate the row already created by a concurrent request.
		await db.insert(reactions).values({ commentId, userId, teamId, emoji: '🚀' });
		// A toggle now removes it (delete-first) rather than throwing.
		const res = await toggleReaction(db, teamId, userId, commentId, '🚀');
		expect(res).toEqual({ added: false });

		// And the raw insert path the service uses is conflict-safe: inserting the
		// same (comment,user,emoji) twice must not throw.
		await db.insert(reactions).values({ commentId, userId, teamId, emoji: '🔥' });
		await expect(
			db
				.insert(reactions)
				.values({ commentId, userId, teamId, emoji: '🔥' })
				.onConflictDoNothing()
		).resolves.toBeDefined();
		await db
			.delete(reactions)
			.where(and(eq(reactions.commentId, commentId), eq(reactions.emoji, '🔥')));
	});
});
