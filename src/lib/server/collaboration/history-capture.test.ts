/**
 * Option C Phase 1 — editor-side history capture. Verifies the store hook's
 * capture steps directly (no WS round-trip, no commit around them): genesis capture + replay, the
 * skip-when-nothing-new guard (no double-count, since it diffs against the DB
 * log), and incremental deltas with attribution.
 *
 * Each test uses its OWN document (the log starts empty) and a SINGLE live Y.Doc
 * mutated in place — mirroring production, where the store hook always receives
 * the same live document whose state descends from the prior logged states.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as Y from 'yjs';
import * as ypm from 'y-prosemirror';
import { eq } from 'drizzle-orm';
import { documentUpdateAuthors, documentUpdates, users } from '#lib/server/db/schema/index.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import { createCollection } from '../services/collections';
import { createDocument } from '../services/documents';
import {
	getLoggedCoverage,
	listDocumentUpdates,
	reconstructDocumentAt,
} from '../services/document-history';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { applyContentToYDoc, type DocJson } from './document-body-service';
import { editorHistoryDelta, recordEditorHistory } from './history-capture';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';

function paragraph(text: string): DocJson {
	return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

describe('history-capture: the editor delta and its entry (Option C)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let ownerId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const seed = await seedTestTeam('cap-' + Date.now(), db);
		teamId = seed.team.id;
		ownerId = seed.user.id;
		const col = await createCollection(db, { name: 'C', teamId, createdById: ownerId });
		collectionId = col.id;
	});

	async function freshDoc(title: string): Promise<string> {
		const d = await createDocument(db(), { title, teamId, collectionId, createdById: ownerId });
		return d.id;
	}
	const db = getDb;
	/** The store hook's three steps, without the commit around them. */
	async function captureEditorUpdate(
		database: ReturnType<typeof getDb>,
		documentId: string,
		ydoc: Y.Doc,
		authors: string[]
	): Promise<void> {
		const logged = await getLoggedCoverage(database, documentId, teamId);
		const delta = editorHistoryDelta(Y, ydoc, logged);
		if (delta) await recordEditorHistory(database, { documentId, teamId, delta, authors });
	}
	const edit = (ydoc: Y.Doc, content: DocJson) =>
		applyContentToYDoc(ydoc, ypm, getEditorSchema(), () => content);

	it('captures the editor delta (genesis), attributes it, and replays it; idempotent', async () => {
		const documentId = await freshDoc('Genesis');
		const ydoc = new Y.Doc();
		edit(ydoc, paragraph('typed in editor'));

		await captureEditorUpdate(db(), documentId, ydoc, [ownerId]);
		// Re-running with no change since the last logged state must not add an entry.
		await captureEditorUpdate(db(), documentId, ydoc, [ownerId]);

		const log = await listDocumentUpdates(db(), documentId, teamId);
		expect(log).toHaveLength(1);
		expect(log[0]!.origin).toBe('editor');
		expect(log[0]!.authorUserId).toBe(ownerId);
		const state = await reconstructDocumentAt(db(), documentId, teamId);
		expect(tiptapJsonToPlainText(state!)).toContain('typed in editor');
	});

	it('should record everyone who typed in the save window, the last one as author', async () => {
		const documentId = await freshDoc('Two authors');
		const second = takeFirst(
			await db()
				.insert(users)
				.values({ email: `second-${Date.now()}@example.com`, name: 'Second', teamId })
				.returning()
		);
		const ydoc = new Y.Doc();
		edit(ydoc, paragraph('typed by two people'));

		await captureEditorUpdate(db(), documentId, ydoc, [ownerId, second.id]);

		const log = await listDocumentUpdates(db(), documentId, teamId);
		expect(log).toHaveLength(1);
		expect(log[0]!.authorUserId).toBe(second.id);
		expect(log[0]!.actorKind).toBe('session');
		expect(log[0]!.actorRef).toBeNull();
		const authors = await db()
			.select({ userId: documentUpdateAuthors.userId })
			.from(documentUpdateAuthors)
			.innerJoin(documentUpdates, eq(documentUpdates.id, documentUpdateAuthors.updateId))
			.where(eq(documentUpdates.documentId, documentId));
		expect(authors.map((a) => a.userId).sort()).toEqual([ownerId, second.id].sort());
	});

	it('should record no author rows for a change nobody is known to have made', async () => {
		const documentId = await freshDoc('No author');
		const ydoc = new Y.Doc();
		edit(ydoc, paragraph('from nowhere'));

		await captureEditorUpdate(db(), documentId, ydoc, []);

		const log = await listDocumentUpdates(db(), documentId, teamId);
		expect(log[0]!.authorUserId).toBeNull();
		const authors = await db()
			.select({ userId: documentUpdateAuthors.userId })
			.from(documentUpdateAuthors)
			.innerJoin(documentUpdates, eq(documentUpdates.id, documentUpdateAuthors.updateId))
			.where(eq(documentUpdates.documentId, documentId));
		expect(authors).toHaveLength(0);
	});

	it('appends an incremental delta on a further edit to the same live doc', async () => {
		const documentId = await freshDoc('Incremental');
		const ydoc = new Y.Doc();
		edit(ydoc, paragraph('first'));
		await captureEditorUpdate(db(), documentId, ydoc, [ownerId]);

		// Same live doc, further edit → incremental delta on top of the genesis.
		edit(ydoc, paragraph('first then second'));
		await captureEditorUpdate(db(), documentId, ydoc, [ownerId]);

		const log = await listDocumentUpdates(db(), documentId, teamId);
		expect(log).toHaveLength(2);
		const latest = await reconstructDocumentAt(db(), documentId, teamId);
		expect(tiptapJsonToPlainText(latest!)).toContain('first then second');
		// Reconstruct at the genesis cut shows only the first state.
		const atGenesis = await reconstructDocumentAt(db(), documentId, teamId, log[1]!.seq);
		expect(tiptapJsonToPlainText(atGenesis!)).toContain('first');
		expect(tiptapJsonToPlainText(atGenesis!)).not.toContain('then second');
	});

	it('should record a change that only deletes text', async () => {
		const documentId = await freshDoc('Delete only');
		const ydoc = new Y.Doc();
		edit(ydoc, paragraph('keep this and remove that'));
		await captureEditorUpdate(db(), documentId, ydoc, [ownerId]);
		const before = Buffer.from(Y.encodeStateVector(ydoc));

		// Deleting moves no clock: the state vector stays where it was.
		edit(ydoc, paragraph('keep this'));
		expect(Buffer.from(Y.encodeStateVector(ydoc)).equals(before)).toBe(true);
		await captureEditorUpdate(db(), documentId, ydoc, [ownerId]);

		const log = await listDocumentUpdates(db(), documentId, teamId);
		expect(log).toHaveLength(2);
		const latest = await reconstructDocumentAt(db(), documentId, teamId);
		expect(latest).not.toBeNull();
		expect(tiptapJsonToPlainText(latest ?? {})).toBe('keep this');
	});

	it('should find nothing new in an empty document without history', () => {
		expect(editorHistoryDelta(Y, new Y.Doc(), null)).toBeNull();
	});

	it('should hold only what the document held when the delta was taken', async () => {
		const documentId = await freshDoc('Same tick');
		const ydoc = new Y.Doc();
		edit(ydoc, paragraph('stored'));
		const logged = await getLoggedCoverage(db(), documentId, teamId);
		const delta = editorHistoryDelta(Y, ydoc, logged)!; // the document is not empty

		// Typed after the snapshot was taken, before the commit ran.
		edit(ydoc, paragraph('stored and typed later'));
		await recordEditorHistory(db(), { documentId, teamId, delta, authors: [ownerId] });

		const latest = await reconstructDocumentAt(db(), documentId, teamId);
		expect(latest).not.toBeNull();
		expect(tiptapJsonToPlainText(latest ?? {})).toBe('stored');
	});
});
