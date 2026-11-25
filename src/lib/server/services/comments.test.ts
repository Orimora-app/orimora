/**
 * Integration tests for the Comments service after the ADR-0003 migration.
 *
 * Closes regression coverage for:
 *   - F-03-003 (`deleteComment` admin path skipped teamId → cross-team-leak)
 *   - F-03-025 (`resolveThread` / `unresolveThread` had no teamId in WHERE)
 *
 * Plus general coverage for the new ServiceActor signatures (createComment,
 * updateComment, listComments). The service itself never had a test file
 * before this welle — addresses the "0 % service test coverage" sub-issue.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { eq, and } from 'drizzle-orm';
import {
	createComment,
	updateComment,
	deleteComment,
	listComments,
	resolveThread,
	unresolveThread,
} from './comments';
import { createDocument, deleteDocument } from './documents';
import { createCollection } from './collections';
import { setPermission } from './permissions';
import { comments, collections } from '#lib/server/db/schema/index.ts';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { users } from '#lib/server/db/schema/index.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';

const writeCaps: Capability[] = ['document.create'];
const writeAndCommentDelete: Capability[] = ['document.create', 'comment.delete_any'];

describe('Comments Service (Integration) — ADR 0003 migration', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let collectionId: string;
	let docId: string;

	let memberId: string; // non-admin team member with write cap
	let otherMemberId: string; // non-admin team member with write + comment.delete_any cap

	let foreignTeamId: string;
	let foreignUserId: string;
	let foreignDocId: string;
	let foreignCommentId: string;

	beforeAll(async () => {
		const db = getDb();
		// Primary team — owner is system-admin (default seed).
		const { team, user } = await seedTestTeam('comments-A-' + Date.now(), db);
		teamId = team.id;
		ownerId = user.id;

		const col = await createCollection(db, {
			name: 'Comments Col',
			teamId,
			createdById: ownerId,
		});
		collectionId = col.id;

		const doc = await createDocument(db, {
			title: 'Comments Doc',
			teamId,
			createdById: ownerId,
			collectionId,
		});
		docId = doc.id;

		// Two non-admin members (avoid system-admin bypass for cap-gate tests).
		const m1 = takeFirst(
			await db
				.insert(users)
				.values({
					email: `member1-${Date.now()}@example.com`,
					name: 'Member One',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				})
				.returning(),
			'comments:member1'
		);
		memberId = m1.id;

		const m2 = takeFirst(
			await db
				.insert(users)
				.values({
					email: `member2-${Date.now()}@example.com`,
					name: 'Member Two',
					teamId,
					role: 'member',
					isSystemAdmin: false,
				})
				.returning(),
			'comments:member2'
		);
		otherMemberId = m2.id;

		// Members need ACL on the doc to comment / read.
		for (const uid of [memberId, otherMemberId]) {
			await setPermission(db, teamId, {
				resourceType: 'document',
				resourceId: docId,
				userId: uid,
				permission: 'read_write',
			});
		}

		// Foreign team — used for cross-team regression tests (F-03-003 / F-03-025).
		const foreign = await seedTestTeam('comments-B-' + Date.now(), db);
		foreignTeamId = foreign.team.id;
		foreignUserId = foreign.user.id;

		const foreignCol = await createCollection(db, {
			name: 'Foreign Col',
			teamId: foreignTeamId,
			createdById: foreignUserId,
		});
		const foreignDoc = await createDocument(db, {
			title: 'Foreign Doc',
			teamId: foreignTeamId,
			createdById: foreignUserId,
			collectionId: foreignCol.id,
		});
		foreignDocId = foreignDoc.id;

		// Seed a foreign comment we will try to attack from team A.
		const foreignActor = makeTestActor({
			userId: foreignUserId,
			teamId: foreignTeamId,
			isSystemAdmin: true,
		});
		const created = await createComment(db, foreignActor, {
			documentId: foreignDocId,
			content: 'foreign-thread-root',
		});
		foreignCommentId = created.id;
	});

	// ── createComment ───────────────────────────────────────────────────────

	describe('createComment', () => {
		it('owner (system admin) creates a root comment — actor.userId pinned as createdById', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId: ownerId, teamId, isSystemAdmin: true });
			const c = await createComment(db, actor, {
				documentId: docId,
				content: 'hello world',
			});
			expect(c.createdById).toBe(ownerId);
			expect(c.teamId).toBe(teamId);
			expect(c.documentId).toBe(docId);
			expect(c.parentCommentId).toBeNull();
		});

		it('member with read_write ACL + document.create cap can comment', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			const c = await createComment(db, actor, {
				documentId: docId,
				content: 'member-comment',
			});
			expect(c.createdById).toBe(memberId);
		});

		it('rejects with NO_CAPABILITY when actor lacks document.create cap', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId: memberId, teamId, capabilities: [] });
			await expect(
				createComment(db, actor, { documentId: docId, content: 'no-cap' })
			).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
				capability: 'document.create',
			});
		});

		it('rejects with NOT_FOUND on cross-team documentId (no enumeration)', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			await expect(
				createComment(db, actor, { documentId: foreignDocId, content: 'leak attempt' })
			).rejects.toMatchObject({ name: 'AccessDeniedError', code: 'NOT_FOUND' });
		});
	});

	// ── updateComment ───────────────────────────────────────────────────────

	describe('updateComment', () => {
		it('author can update own comment', async () => {
			const db = getDb();
			const author = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			const c = await createComment(db, author, {
				documentId: docId,
				content: 'first draft',
			});
			const updated = await updateComment(db, author, c.id, 'second draft');
			expect(updated?.content).toBe('second draft');
		});

		it('non-author (even system admin) gets NO_PERMISSION — comments are append-only for others', async () => {
			const db = getDb();
			const author = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			const c = await createComment(db, author, { documentId: docId, content: 'mine' });
			const adminActor = makeTestActor({ userId: ownerId, teamId, isSystemAdmin: true });
			await expect(updateComment(db, adminActor, c.id, 'hijacked')).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_PERMISSION',
			});
		});

		it('rejects with NOT_FOUND on cross-team commentId', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId: ownerId, teamId, isSystemAdmin: true });
			await expect(
				updateComment(db, actor, foreignCommentId, 'attack')
			).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NOT_FOUND',
			});
		});
	});

	// ── deleteComment (F-03-003) ────────────────────────────────────────────

	describe('deleteComment — F-03-003 regression', () => {
		it('author can delete own comment without comment.delete_any cap', async () => {
			const db = getDb();
			const author = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			const c = await createComment(db, author, { documentId: docId, content: 'to delete' });
			const ok = await deleteComment(db, author, c.id);
			expect(ok).toBe(true);

			const [check] = await db.select().from(comments).where(eq(comments.id, c.id));
			expect(check).toBeUndefined();
		});

		it('non-author with comment.delete_any cap can delete', async () => {
			const db = getDb();
			const author = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			const c = await createComment(db, author, {
				documentId: docId,
				content: 'to be moderated',
			});

			const moderator = makeTestActor({
				userId: otherMemberId,
				teamId,
				capabilities: writeAndCommentDelete,
			});
			const ok = await deleteComment(db, moderator, c.id);
			expect(ok).toBe(true);
		});

		it('non-author WITHOUT comment.delete_any cap → NO_CAPABILITY', async () => {
			const db = getDb();
			const author = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			const c = await createComment(db, author, {
				documentId: docId,
				content: 'untouchable',
			});

			const stranger = makeTestActor({
				userId: otherMemberId,
				teamId,
				capabilities: writeCaps,
			});
			await expect(deleteComment(db, stranger, c.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
				capability: 'comment.delete_any',
			});
		});

		it('cross-team admin CANNOT delete foreign-team comment (F-03-003 fix)', async () => {
			// This is the regression test for F-03-003: pre-fix, an actor with
			// `comment.delete_any` in their own team could pass any commentId
			// (incl. a foreign-team comment) and the WHERE was just `id = ?`.
			const db = getDb();
			const attacker = makeTestActor({
				userId: ownerId,
				teamId,
				isSystemAdmin: true, // even worst-case privilege in OWN team
				capabilities: writeAndCommentDelete,
			});
			await expect(deleteComment(db, attacker, foreignCommentId)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NOT_FOUND',
			});

			// Sanity-check: foreign comment is still there.
			const [stillThere] = await db
				.select()
				.from(comments)
				.where(eq(comments.id, foreignCommentId));
			expect(stillThere).toBeDefined();
		});
	});

	// ── resolveThread / unresolveThread (F-03-025) ──────────────────────────

	describe('resolveThread / unresolveThread — F-03-025 regression', () => {
		it('write-cap user can resolve a root thread, resolvedById = actor.userId', async () => {
			const db = getDb();
			const author = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			const root = await createComment(db, author, {
				documentId: docId,
				content: 'discuss this',
			});
			const moderator = makeTestActor({
				userId: otherMemberId,
				teamId,
				capabilities: writeCaps,
			});
			const resolved = await resolveThread(db, moderator, root.id);
			expect(resolved?.resolvedAt).toBeInstanceOf(Date);
			expect(resolved?.resolvedById).toBe(otherMemberId);

			const unres = await unresolveThread(db, moderator, root.id);
			expect(unres?.resolvedAt).toBeNull();
			expect(unres?.resolvedById).toBeNull();
		});

		it('reply (parentCommentId !== null) cannot be resolved — NOT_FOUND', async () => {
			const db = getDb();
			const author = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			const root = await createComment(db, author, { documentId: docId, content: 'root' });
			const reply = await createComment(db, author, {
				documentId: docId,
				content: 'reply',
				parentCommentId: root.id,
			});

			await expect(resolveThread(db, author, reply.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NOT_FOUND',
			});
		});

		it('cross-team commentId is rejected with NOT_FOUND (F-03-025 fix)', async () => {
			const db = getDb();
			const attacker = makeTestActor({
				userId: ownerId,
				teamId,
				isSystemAdmin: true,
				capabilities: writeCaps,
			});
			await expect(resolveThread(db, attacker, foreignCommentId)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NOT_FOUND',
			});

			// Sanity: foreign comment unchanged.
			const stillUnresolved = takeFirst(
				await db
					.select({ resolvedAt: comments.resolvedAt })
					.from(comments)
					.where(eq(comments.id, foreignCommentId)),
				'comments:stillUnresolved'
			);
			expect(stillUnresolved.resolvedAt).toBeNull();
		});

		it('actor without document.create cap → NO_CAPABILITY', async () => {
			const db = getDb();
			const author = makeTestActor({ userId: memberId, teamId, capabilities: writeCaps });
			const root = await createComment(db, author, {
				documentId: docId,
				content: 'cap-test',
			});

			const noCap = makeTestActor({ userId: otherMemberId, teamId, capabilities: [] });
			await expect(resolveThread(db, noCap, root.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NO_CAPABILITY',
				capability: 'document.create',
			});
		});
	});

	// ── listComments ────────────────────────────────────────────────────────

	describe('listComments', () => {
		it('returns comments for the document (visible to authorized actor)', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId: ownerId, teamId, isSystemAdmin: true });
			const rows = await listComments(db, actor, docId);
			// Every previous it() leaves at least one comment behind. The exact
			// count depends on test order, so we just assert the shape and
			// team-isolation invariant.
			for (const r of rows) {
				expect(r.documentId).toBe(docId);
				expect(typeof r.content).toBe('string');
			}
		});

		it('cross-team document → NOT_FOUND (no leak via list)', async () => {
			const db = getDb();
			const actor = makeTestActor({ userId: ownerId, teamId, isSystemAdmin: false });
			await expect(listComments(db, actor, foreignDocId)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NOT_FOUND',
			});
		});

		it('A3-I-1: a team member without an explicit grant can read comments on a doc in an UNRESTRICTED collection', async () => {
			const db = getDb();
			// No ACL on docId, not the owner, not an admin. Pre-fix this threw
			// NO_PERMISSION even though the parent collection is team-readable.
			const fresh = takeFirst(
				await db
					.insert(users)
					.values({
						email: `member-nogrant-${Date.now()}@example.com`,
						name: 'No Grant',
						teamId,
						role: 'member',
						isSystemAdmin: false,
					})
					.returning(),
				'comments:nogrant'
			);
			const actor = makeTestActor({ userId: fresh.id, teamId, isSystemAdmin: false });
			const rows = await listComments(db, actor, docId);
			expect(Array.isArray(rows)).toBe(true);
			for (const r of rows) expect(r.documentId).toBe(docId);
		});

		it('A3-I-1: a RESTRICTED collection still hides comments from a member without a grant (NOT_FOUND)', async () => {
			const db = getDb();
			const restrictedCol = await createCollection(db, {
				name: 'Restricted Col',
				teamId,
				createdById: ownerId,
			});
			await db
				.update(collections)
				.set({ isRestricted: true })
				.where(eq(collections.id, restrictedCol.id));
			const rdoc = await createDocument(db, {
				title: 'Restricted Doc',
				teamId,
				createdById: ownerId,
				collectionId: restrictedCol.id,
			});
			const fresh = takeFirst(
				await db
					.insert(users)
					.values({
						email: `member-restricted-${Date.now()}@example.com`,
						name: 'No Grant R',
						teamId,
						role: 'member',
						isSystemAdmin: false,
					})
					.returning(),
				'comments:nogrant-restricted'
			);
			const actor = makeTestActor({ userId: fresh.id, teamId, isSystemAdmin: false });
			await expect(listComments(db, actor, rdoc.id)).rejects.toMatchObject({
				name: 'AccessDeniedError',
				code: 'NOT_FOUND',
			});
		});
	});

	// ── End-to-end: cleanup of orphan comments via doc cascade ──────────────

	describe('cascade behaviour', () => {
		it('deleting a document soft-deletes via service but comments stay (revisionable)', async () => {
			const db = getDb();
			const ownerActor = makeTestActor({
				userId: ownerId,
				teamId,
				isSystemAdmin: true,
				capabilities: writeAndCommentDelete,
			});

			const newDoc = await createDocument(db, {
				title: 'Doc to trash',
				teamId,
				createdById: ownerId,
				collectionId,
			});
			const c = await createComment(db, ownerActor, {
				documentId: newDoc.id,
				content: 'orphan candidate',
			});

			// `deleteDocument` is a soft-delete (sets deletedAt); comment row stays.
			await deleteDocument(db, ownerActor, newDoc.id);
			const [stillThere] = await db
				.select()
				.from(comments)
				.where(and(eq(comments.id, c.id), eq(comments.teamId, teamId)));
			expect(stillThere).toBeDefined();
		});
	});
});
