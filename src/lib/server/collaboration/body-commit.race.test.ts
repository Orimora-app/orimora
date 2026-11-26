/**
 * Concurrency of the single body writer, on real committed connections (Mode B).
 * See `body-commit.ts` for the locking rules these pin down.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { prosemirrorJSONToYDoc } from 'y-prosemirror';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { documents } from '#lib/server/db/schema/index.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { getSharedTestDb, seedTestTeam, cleanupTeam, takeFirst } from '../../../tests/helpers/db';
import { commitBody, loadSnapshotModules, snapshotYDoc, type SnapshotModules } from './body-commit';

const ROUNDS = 8;

const linkTo = (id: string, round: number) => ({
	type: 'doc',
	content: [
		{
			type: 'paragraph',
			content: [
				{
					type: 'text',
					text: `round ${round}`,
					marks: [{ type: 'link', attrs: { href: `/doc/${id}` } }],
				},
			],
		},
	],
});

describe('commitBody concurrency (committed connections)', () => {
	let modules: SnapshotModules;
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		modules = await loadSnapshotModules();
		const seeded = await seedTestTeam('body-commit-race-' + Date.now(), getSharedTestDb());
		teamId = seeded.team.id;
		userId = seeded.user.id;
	}, 30_000);

	afterAll(async () => {
		if (teamId) await cleanupTeam(teamId);
	});

	function snapshotOf(content: Record<string, unknown>) {
		const ydoc = prosemirrorJSONToYDoc(getEditorSchema(), content, 'prosemirror');
		try {
			return snapshotYDoc(ydoc, modules);
		} finally {
			ydoc.destroy();
		}
	}

	const commit = (documentId: string, content: Record<string, unknown>) =>
		commitBody(getSharedTestDb(), {
			documentId,
			teamId,
			snapshot: snapshotOf(content),
			authorUserId: userId,
		});

	it('should save two documents that link each other at the same time without deadlock', async () => {
		const db = getSharedTestDb();
		const a = await createDocument(db, { teamId, createdById: userId, title: 'A' });
		const b = await createDocument(db, { teamId, createdById: userId, title: 'B' });

		for (let round = 1; round <= ROUNDS; round++) {
			const results = await Promise.all([
				commit(a.id, linkTo(b.id, round)),
				commit(b.id, linkTo(a.id, round)),
			]);
			expect(results.map((r) => r.status)).toEqual(['committed', 'committed']);
		}
	}, 60_000);

	it('should serialise commits to the same document and count each change once', async () => {
		const db = getSharedTestDb();
		const target = await createDocument(db, { teamId, createdById: userId, title: 'Same' });
		const other = await createDocument(db, { teamId, createdById: userId, title: 'Other' });
		const before = takeFirst(
			await db.select().from(documents).where(eq(documents.id, target.id))
		);

		const results = await Promise.all(
			Array.from({ length: ROUNDS }, (_, i) => commit(target.id, linkTo(other.id, i + 1)))
		);

		expect(results.every((r) => r.status === 'committed')).toBe(true);
		const changed = results.filter((r) => r.changed).length;
		const after = takeFirst(
			await db.select().from(documents).where(eq(documents.id, target.id))
		);
		expect(after.revision).toBe(before.revision + changed);
	}, 60_000);
});
