/**
 * F-05-003 regression — root-comment deletion must not cascade-erase replies
 * authored by other users.
 *
 * Pre-fix: comments.parent_comment_id was ON DELETE CASCADE, so deleting
 * a root comment by user A also deleted every reply by users B/C/D under
 * that thread. Two harms: (1) third-party content vanishes silently;
 * (2) A's GDPR erasure right cascades onto B's retention right.
 *
 * Post-fix: the service layer tombstones root comments that still have
 * replies — content is replaced with a placeholder, `deletedAt` is set,
 * the row stays in place so reply authorship survives. Leaf comments and
 * reply-less roots are still hard-deleted.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq, and, isNull } from 'drizzle-orm';
import {
	createComment,
	deleteComment,
	listComments,
	updateComment,
	DELETED_COMMENT_PLACEHOLDER,
} from './comments';
import { createDocument } from './documents';
import { createCollection } from './collections';
import { setPermission } from './permissions';
import { comments } from '#lib/server/db/schema/index.ts';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { users } from '#lib/server/db/schema/index.ts';
import { AccessDeniedError } from './access-control';

describe('Comments — F-05-003 tombstone-instead-of-cascade', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let aliceId: string;
	let bobId: string;
	let docId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('comments-cascade-' + Date.now(), db);
		teamId = team.id;
		aliceId = user.id;

		const bob = takeFirst(
			await db
				.insert(users)
				.values({
					email: `bob-cascade-${Date.now()}@example.com`,
					name: 'Bob',
					teamId,
				})
				.returning(),
			'cascade:bob'
		);
		bobId = bob.id;

		const col = await createCollection(db, {
			teamId,
			name: 'cascade-col',
			createdById: aliceId,
		});
		const doc = await createDocument(db, {
			teamId,
			collectionId: col.id,
			createdById: aliceId,
			title: 'cascade-doc',
		});
		docId = doc.id;

		// Bob is a non-admin team member and needs an explicit ACL on the doc
		// to read/comment. Alice is the seedTestTeam system-admin, so she
		// bypasses ACL via assertResourceAccess automatically.
		await setPermission(db, teamId, {
			resourceType: 'document',
			resourceId: docId,
			userId: bobId,
			permission: 'read_write',
		});
	});

	const aliceActor = () =>
		makeTestActor({
			userId: aliceId,
			teamId,
			isSystemAdmin: true,
			capabilities: ['document.create'],
		});

	const bobActor = () =>
		makeTestActor({
			userId: bobId,
			teamId,
			capabilities: ['document.create'],
		});

	it('hard-deletes a root comment with NO replies', async () => {
		const db = getDb();
		const root = await createComment(db, aliceActor(), {
			documentId: docId,
			content: 'orphan root by alice',
		});

		const ok = await deleteComment(db, aliceActor(), root.id);
		expect(ok).toBe(true);

		const [row] = await db.select().from(comments).where(eq(comments.id, root.id)).limit(1);
		expect(row).toBeUndefined();
	});

	it("tombstones a root comment when another user's reply exists, preserving the reply row", async () => {
		const db = getDb();
		const root = await createComment(db, aliceActor(), {
			documentId: docId,
			content: 'sensitive thing alice said',
		});

		const reply = await createComment(db, bobActor(), {
			documentId: docId,
			content: 'thoughtful reply by bob',
			parentCommentId: root.id,
		});

		const ok = await deleteComment(db, aliceActor(), root.id);
		expect(ok).toBe(true);

		const [rootAfter] = await db
			.select()
			.from(comments)
			.where(eq(comments.id, root.id))
			.limit(1);
		expect(rootAfter).toBeDefined();
		expect(rootAfter?.deletedAt).not.toBeNull();
		expect(rootAfter?.content).toBe(DELETED_COMMENT_PLACEHOLDER);
		expect(rootAfter?.createdById).toBe(aliceId); // authorship preserved

		const [replyAfter] = await db
			.select()
			.from(comments)
			.where(eq(comments.id, reply.id))
			.limit(1);
		expect(replyAfter).toBeDefined();
		expect(replyAfter?.content).toBe('thoughtful reply by bob');
		expect(replyAfter?.createdById).toBe(bobId);
	});

	it('hard-deletes a reply (leaf) even when other replies share the same root', async () => {
		const db = getDb();
		const root = await createComment(db, aliceActor(), {
			documentId: docId,
			content: 'root for leaf-delete test',
		});
		const leaf = await createComment(db, bobActor(), {
			documentId: docId,
			content: 'leaf reply',
			parentCommentId: root.id,
		});

		const ok = await deleteComment(db, bobActor(), leaf.id);
		expect(ok).toBe(true);

		const [row] = await db.select().from(comments).where(eq(comments.id, leaf.id)).limit(1);
		expect(row).toBeUndefined();
	});

	it('listComments returns the tombstoned row with deletedAt populated', async () => {
		const db = getDb();
		const root = await createComment(db, aliceActor(), {
			documentId: docId,
			content: 'listable root',
		});
		await createComment(db, bobActor(), {
			documentId: docId,
			content: 'preserves the thread',
			parentCommentId: root.id,
		});

		await deleteComment(db, aliceActor(), root.id);

		const all = await listComments(db, aliceActor(), docId);
		const seen = all.find((c) => c.id === root.id);
		expect(seen).toBeDefined();
		expect(seen?.deletedAt).not.toBeNull();
		expect(seen?.content).toBe(DELETED_COMMENT_PLACEHOLDER);
	});

	it('updateComment refuses to edit a tombstoned row (no zombie revival)', async () => {
		const db = getDb();
		const root = await createComment(db, aliceActor(), {
			documentId: docId,
			content: 'will be tombstoned',
		});
		await createComment(db, bobActor(), {
			documentId: docId,
			content: 'reply pinning the root',
			parentCommentId: root.id,
		});
		await deleteComment(db, aliceActor(), root.id);

		await expect(updateComment(db, aliceActor(), root.id, 'undeleted?')).rejects.toBeInstanceOf(
			AccessDeniedError
		);
	});

	it('double-delete is idempotent (no error, returns true)', async () => {
		const db = getDb();
		const root = await createComment(db, aliceActor(), {
			documentId: docId,
			content: 'double-delete root',
		});
		await createComment(db, bobActor(), {
			documentId: docId,
			content: 'reply pinning',
			parentCommentId: root.id,
		});

		expect(await deleteComment(db, aliceActor(), root.id)).toBe(true);
		expect(await deleteComment(db, aliceActor(), root.id)).toBe(true);

		// Should still exist with deletedAt set.
		const [row] = await db.select().from(comments).where(eq(comments.id, root.id)).limit(1);
		expect(row?.deletedAt).not.toBeNull();
	});

	it('active comments are findable via the partial index condition', async () => {
		const db = getDb();
		const active = await db
			.select({ id: comments.id })
			.from(comments)
			.where(and(eq(comments.documentId, docId), isNull(comments.deletedAt)));
		// At least the reply rows from prior tests should be active.
		expect(active.length).toBeGreaterThan(0);
	});
});
