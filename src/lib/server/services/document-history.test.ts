/**
 * Option C Phase 1 — append-only history log. Verifies real y-prosemirror updates
 * round-trip through the log: append → reconstruct any past state by replay,
 * correct author/origin attribution, tenant isolation, and the size guard.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as Y from 'yjs';
import * as ypm from 'y-prosemirror';
import { eq } from 'drizzle-orm';
import {
	seedTestTeam,
	useTestTransaction,
	makeTestActor,
	takeFirst,
} from '../../../tests/helpers/db';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { getEditorSchema } from '#lib/editor-schema.ts';
import {
	applyContentToYDoc,
	type DocJson,
} from '#lib/server/collaboration/document-body-service.ts';
import { appendDocumentUpdate } from './document-update-log';
import {
	reconstructDocumentAt,
	listDocumentUpdates,
	createDocumentSnapshot,
	getDocumentTimeline,
	getTimelineDiff,
	compactDocumentHistory,
} from './document-history';
import { AccessDeniedError } from './access-control';
import { documentSnapshots, documentCheckpoints, users } from '#lib/server/db/schema/index.ts';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';

function paragraph(text: string): DocJson {
	return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

/** Generates the real Yjs delta for replacing the doc body with `content`. */
function deltaFor(ydoc: Y.Doc, content: DocJson): Buffer {
	const schema = getEditorSchema();
	let captured: Buffer | undefined;
	const handler = (u: Uint8Array) => (captured = Buffer.from(u));
	ydoc.on('update', handler);
	applyContentToYDoc(ydoc, ypm, schema, () => content);
	ydoc.off('update', handler);
	if (!captured) throw new Error('no update captured');
	return captured;
}

describe('document-history (Option C, Phase 1)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let documentId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('hist-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		const col = await createCollection(db, { name: 'H', teamId, createdById: ownerId });
		const doc = await createDocument(db, {
			title: 'Hist',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		documentId = doc.id;
	});

	it('appends updates and reconstructs every past state by replay', async () => {
		const db = getDb();
		const ydoc = new Y.Doc();
		const u1 = deltaFor(ydoc, paragraph('Hello'));
		const u2 = deltaFor(ydoc, paragraph('Hello World'));

		const r1 = await appendDocumentUpdate(db, {
			documentId,
			teamId,
			update: u1,
			authorUserId: ownerId,
			origin: 'editor',
		});
		const r2 = await appendDocumentUpdate(db, {
			documentId,
			teamId,
			update: u2,
			authorUserId: ownerId,
			origin: 'mcp',
		});
		expect(r1.ok && r2.ok).toBe(true);
		if (!r1.ok || !r2.ok) return;

		// Reconstruct at the first cut → "Hello"; latest → "Hello World".
		const atFirst = await reconstructDocumentAt(db, documentId, teamId, r1.seq);
		const latest = await reconstructDocumentAt(db, documentId, teamId);
		expect(tiptapJsonToPlainText(atFirst!).trim()).toBe('Hello');
		expect(tiptapJsonToPlainText(latest!).trim()).toBe('Hello World');
	});

	it('rejects an undecodable update at append time (T-C-8)', async () => {
		const db = getDb();
		const res = await appendDocumentUpdate(db, {
			documentId,
			teamId,
			update: Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]), // not a valid Yjs update
			authorUserId: ownerId,
			origin: 'editor',
		});
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.reason).toBe('invalid');
	});

	it('lists the log newest-first with author + origin attribution', async () => {
		const db = getDb();
		const log = await listDocumentUpdates(db, documentId, teamId);
		expect(log.length).toBeGreaterThanOrEqual(2);
		// newest first
		expect(log[0]!.seq).toBeGreaterThan(log[1]!.seq);
		expect(log[0]!.origin).toBe('mcp');
		expect(log[0]!.authorUserId).toBe(ownerId);
		expect(log.every((e) => e.authorUserId === ownerId)).toBe(true);
	});

	it('returns null for a document with no history', async () => {
		const db = getDb();
		const seed = await seedTestTeam('hist-empty-' + Date.now(), db);
		const col = await createCollection(db, {
			name: 'E',
			teamId: seed.team.id,
			createdById: seed.user.id,
		});
		const doc = await createDocument(db, {
			title: 'Empty',
			teamId: seed.team.id,
			collectionId: col.id,
			createdById: seed.user.id,
		});
		expect(await reconstructDocumentAt(db, doc.id, seed.team.id)).toBeNull();
	});

	it('is tenant-scoped: reconstruct with the wrong team sees no history', async () => {
		const db = getDb();
		const other = await seedTestTeam('hist-other-' + Date.now(), db);
		expect(await reconstructDocumentAt(db, documentId, other.team.id)).toBeNull();
	});

	it('rejects an oversized update (size guard)', async () => {
		const db = getDb();
		const huge = Buffer.alloc(64 * 1024 * 1024, 1); // 64 MB — well over the collab ceiling
		const res = await appendDocumentUpdate(db, {
			documentId,
			teamId,
			update: huge,
			authorUserId: ownerId,
			origin: 'editor',
		});
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.reason).toBe('too_large');
	});
});

describe('document-history snapshots (Option C, Phase 2)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let documentId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('snap-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		const col = await createCollection(db, { name: 'S', teamId, createdById: ownerId });
		const doc = await createDocument(db, {
			title: 'Snap',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		documentId = doc.id;
	});

	it('snapshots the log and reconstructs via snapshot+window (incl. pre/post-snapshot cuts)', async () => {
		const db = getDb();
		const ydoc = new Y.Doc();
		const append = async (content: DocJson) => {
			const r = await appendDocumentUpdate(db, {
				documentId,
				teamId,
				update: deltaFor(ydoc, content),
				authorUserId: ownerId,
				origin: 'editor',
			});
			if (!r.ok) throw new Error('append failed');
			return r.seq;
		};

		await append(paragraph('A'));
		const seq2 = await append(paragraph('A B'));
		const seq3 = await append(paragraph('A B C'));

		// Snapshot at the current max seq (= seq3).
		const snapSeq = await createDocumentSnapshot(db, documentId, teamId);
		expect(snapSeq).toBe(seq3);
		const snaps = await db
			.select({ upToSeq: documentSnapshots.upToSeq })
			.from(documentSnapshots)
			.where(eq(documentSnapshots.documentId, documentId));
		expect(snaps).toHaveLength(1);
		expect(snaps[0]!.upToSeq).toBe(seq3);

		// A further edit after the snapshot → reconstructed via snapshot + window.
		await append(paragraph('A B C D'));
		const latest = await reconstructDocumentAt(db, documentId, teamId);
		expect(tiptapJsonToPlainText(latest!)).toBe('A B C D');

		// Cut AT the snapshot seq → snapshot + empty window.
		const atSnap = await reconstructDocumentAt(db, documentId, teamId, seq3);
		expect(tiptapJsonToPlainText(atSnap!)).toBe('A B C');

		// Cut BEFORE the snapshot → no snapshot ≤ seq2, replays from the start.
		const beforeSnap = await reconstructDocumentAt(db, documentId, teamId, seq2);
		expect(tiptapJsonToPlainText(beforeSnap!)).toBe('A B');
	});

	it('createDocumentSnapshot is a no-op when there is nothing new since the last snapshot', async () => {
		const db = getDb();
		// First call already snapshotted up to the latest seq in the prior test's
		// document; use a fresh document for determinism.
		const col = await createCollection(db, { name: 'S2', teamId, createdById: ownerId });
		const doc = await createDocument(db, {
			title: 'Snap2',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		const ydoc = new Y.Doc();
		await appendDocumentUpdate(db, {
			documentId: doc.id,
			teamId,
			update: deltaFor(ydoc, paragraph('only')),
			authorUserId: ownerId,
			origin: 'editor',
		});
		expect(await createDocumentSnapshot(db, doc.id, teamId)).not.toBeNull();
		// Nothing appended since → second snapshot is a no-op.
		expect(await createDocumentSnapshot(db, doc.id, teamId)).toBeNull();
	});
});

describe('document-history timeline / blame (Option C, Phase 3)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let secondId: string;
	let documentId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('tl-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		const second = takeFirst(
			await db
				.insert(users)
				.values({
					email: `tl2-${Date.now()}@e.com`,
					name: 'Second',
					teamId,
					role: 'member',
				})
				.returning()
		);
		secondId = second.id;
		const col = await createCollection(db, { name: 'TL', teamId, createdById: ownerId });
		const doc = await createDocument(db, {
			title: 'TL',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		documentId = doc.id;

		// Build a history: two owner/editor updates (one burst), then owner/mcp
		// (origin change → new burst), then second/editor (author change → new burst).
		const ydoc = new Y.Doc();
		const append = (content: DocJson, author: string, origin: 'editor' | 'mcp') =>
			appendDocumentUpdate(db, {
				documentId,
				teamId,
				update: deltaFor(ydoc, content),
				authorUserId: author,
				origin,
			});
		await append(paragraph('one'), ownerId, 'editor');
		await append(paragraph('one two'), ownerId, 'editor');
		await append(paragraph('one two three'), ownerId, 'mcp');
		await append(paragraph('one two three four'), secondId, 'editor');
	});

	it('groups updates into author/origin bursts, newest first', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId, isSystemAdmin: true });
		const tl = await getDocumentTimeline(db, actor, documentId);
		expect(tl).toHaveLength(3);
		// newest first: second/editor, then owner/mcp, then the owner/editor burst (2 updates)
		expect(tl[0]!.authorUserId).toBe(secondId);
		expect(tl[0]!.origin).toBe('editor');
		expect(tl[1]!.origin).toBe('mcp');
		expect(tl[1]!.authorUserId).toBe(ownerId);
		expect(tl[2]!.authorUserId).toBe(ownerId);
		expect(tl[2]!.origin).toBe('editor');
		expect(tl[2]!.updateCount).toBe(2);
		expect(tl[0]!.authorName).toBe('Second');
	});

	it('returns the diff (what changed) for a timeline entry', async () => {
		const db = getDb();
		const actor = makeTestActor({ userId: ownerId, teamId, isSystemAdmin: true });
		const tl = await getDocumentTimeline(db, actor, documentId);
		const newest = tl[0]!; // second/editor — added "four"
		const diff = await getTimelineDiff(db, actor, documentId, newest.fromSeq, newest.toSeq);
		expect(diff.view).toBe('lines');
		expect(JSON.stringify(diff)).toContain('four');
	});

	it('is read-gated: an actor without access is denied', async () => {
		const db = getDb();
		const other = await seedTestTeam('tl-other-' + Date.now(), db);
		const stranger = makeTestActor({ userId: other.user.id, teamId: other.team.id });
		await expect(getDocumentTimeline(db, stranger, documentId)).rejects.toThrow(
			AccessDeniedError
		);
	});
});

describe('document-history compaction / GC (Option C, Phase 2b)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('gc-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
	});

	it('prunes old deltas safely: head + snapshot boundaries + checkpoints still reconstruct', async () => {
		const db = getDb();
		const col = await createCollection(db, { name: 'GC', teamId, createdById: ownerId });
		const doc = await createDocument(db, {
			title: 'GC',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		const documentId = doc.id;

		const ydoc = new Y.Doc();
		const append = async (content: DocJson) => {
			const r = await appendDocumentUpdate(db, {
				documentId,
				teamId,
				update: deltaFor(ydoc, content),
				authorUserId: ownerId,
				origin: 'editor',
			});
			if (!r.ok) throw new Error('append failed');
			return r.seq;
		};

		await append(paragraph('a'));
		const s2 = await append(paragraph('a b'));
		const s3 = await append(paragraph('a b c'));
		await createDocumentSnapshot(db, documentId, teamId); // snapshot @ s3
		await append(paragraph('a b c d'));
		await append(paragraph('a b c d e'));
		await createDocumentSnapshot(db, documentId, teamId); // snapshot @ s5

		// A checkpoint at s3 (below the prune floor) must survive compaction.
		await db
			.insert(documentCheckpoints)
			.values({ documentId, teamId, label: 'cp@3', atSeq: s3, createdById: ownerId });

		const { prunedUpdates } = await compactDocumentHistory(db, documentId, teamId, {
			keepIntervals: 1,
		});
		expect(prunedUpdates).toBe(3); // deltas s1..s3 (covered by the s3 snapshot)

		// Head still reconstructs fully (snapshot @ s5 + empty window).
		expect(tiptapJsonToPlainText((await reconstructDocumentAt(db, documentId, teamId))!)).toBe(
			'a b c d e'
		);
		// The checkpoint position still reconstructs (from its protected snapshot @ s3).
		expect(
			tiptapJsonToPlainText((await reconstructDocumentAt(db, documentId, teamId, s3))!)
		).toBe('a b c');
		// A pruned fine-grained point below the floor is gone (retention trade-off).
		expect(await reconstructDocumentAt(db, documentId, teamId, s2)).toBeNull();
		// The pruned deltas are gone from the timeline log too.
		const log = await listDocumentUpdates(db, documentId, teamId);
		expect(log).toHaveLength(2);
	});

	it('bounds snapshot storage: prunes snapshots below the floor, keeps checkpoint snapshots', async () => {
		const db = getDb();
		const col = await createCollection(db, { name: 'GC3', teamId, createdById: ownerId });
		const created = await createDocument(db, {
			title: 'GC3',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		const documentId = created.id;

		const ydoc = new Y.Doc();
		const append = async (content: DocJson) => {
			const r = await appendDocumentUpdate(db, {
				documentId,
				teamId,
				update: deltaFor(ydoc, content),
				authorUserId: ownerId,
				origin: 'editor',
			});
			if (!r.ok) throw new Error('append failed');
			return r.seq;
		};
		const snap = () => createDocumentSnapshot(db, documentId, teamId);

		await append(paragraph('a'));
		await snap(); // snapshot @ s1
		const s2 = await append(paragraph('a b'));
		await snap(); // snapshot @ s2
		await append(paragraph('a b c'));
		await snap(); // snapshot @ s3
		await append(paragraph('a b c d'));
		await snap(); // snapshot @ s4
		await append(paragraph('a b c d e'));
		await snap(); // snapshot @ s5

		// Checkpoint at s2 (below the prune floor) — its snapshot must NOT be pruned.
		await db
			.insert(documentCheckpoints)
			.values({ documentId, teamId, label: 'cp@2', atSeq: s2, createdById: ownerId });

		const before = await db
			.select({ upToSeq: documentSnapshots.upToSeq })
			.from(documentSnapshots)
			.where(eq(documentSnapshots.documentId, documentId));
		expect(before).toHaveLength(5);

		// keepIntervals = 2 → floor = up_to_seq of the 3rd-oldest snapshot (s3).
		const { prunedSnapshots } = await compactDocumentHistory(db, documentId, teamId, {
			keepIntervals: 2,
		});
		// Only the s1 snapshot is removed; the s2 snapshot is protected by the checkpoint.
		expect(prunedSnapshots).toBe(1);

		const after = (
			await db
				.select({ upToSeq: documentSnapshots.upToSeq })
				.from(documentSnapshots)
				.where(eq(documentSnapshots.documentId, documentId))
		)
			.map((r) => r.upToSeq)
			.sort((a, b) => a - b);
		expect(after).toHaveLength(4);
		expect(after).toContain(s2); // checkpoint snapshot survived

		// The checkpoint still reconstructs from its protected snapshot...
		expect(
			tiptapJsonToPlainText((await reconstructDocumentAt(db, documentId, teamId, s2))!)
		).toBe('a b');
		// ...and the head is intact.
		expect(tiptapJsonToPlainText((await reconstructDocumentAt(db, documentId, teamId))!)).toBe(
			'a b c d e'
		);
	});

	it('is a no-op when there are not more than keepIntervals snapshots', async () => {
		const db = getDb();
		const col = await createCollection(db, { name: 'GC2', teamId, createdById: ownerId });
		const doc = await createDocument(db, {
			title: 'GC2',
			teamId,
			collectionId: col.id,
			createdById: ownerId,
		});
		const ydoc = new Y.Doc();
		await appendDocumentUpdate(db, {
			documentId: doc.id,
			teamId,
			update: deltaFor(ydoc, paragraph('x')),
			authorUserId: ownerId,
			origin: 'editor',
		});
		await createDocumentSnapshot(db, doc.id, teamId); // 1 snapshot
		const { prunedUpdates } = await compactDocumentHistory(db, doc.id, teamId, {
			keepIntervals: 1,
		});
		expect(prunedUpdates).toBe(0);
	});
});
