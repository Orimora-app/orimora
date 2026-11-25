/**
 * Option C Phase 1 — editor-side history capture. Verifies the store-hook capture
 * logic directly (no WS round-trip): genesis capture + replay, the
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
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { createCollection } from '../services/collections';
import { createDocument } from '../services/documents';
import { listDocumentUpdates, reconstructDocumentAt } from '../services/document-history';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { applyContentToYDoc, type DocJson } from './document-body-service';
import { captureEditorUpdate } from './history-capture';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';

function paragraph(text: string): DocJson {
	return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

describe('history-capture / captureEditorUpdate (Option C, Phase 1)', () => {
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
	const edit = (ydoc: Y.Doc, content: DocJson) =>
		applyContentToYDoc(ydoc, ypm, getEditorSchema(), () => content);

	it('captures the editor delta (genesis), attributes it, and replays it; idempotent', async () => {
		const documentId = await freshDoc('Genesis');
		const ydoc = new Y.Doc();
		edit(ydoc, paragraph('typed in editor'));

		await captureEditorUpdate(db(), documentId, ydoc, { user: { id: ownerId } });
		// Re-running with no change since the last logged state must not add an entry.
		await captureEditorUpdate(db(), documentId, ydoc, { user: { id: ownerId } });

		const log = await listDocumentUpdates(db(), documentId, teamId);
		expect(log).toHaveLength(1);
		expect(log[0]!.origin).toBe('editor');
		expect(log[0]!.authorUserId).toBe(ownerId);
		const state = await reconstructDocumentAt(db(), documentId, teamId);
		expect(tiptapJsonToPlainText(state!)).toContain('typed in editor');
	});

	it('appends an incremental delta on a further edit to the same live doc', async () => {
		const documentId = await freshDoc('Incremental');
		const ydoc = new Y.Doc();
		edit(ydoc, paragraph('first'));
		await captureEditorUpdate(db(), documentId, ydoc, { user: { id: ownerId } });

		// Same live doc, further edit → incremental delta on top of the genesis.
		edit(ydoc, paragraph('first then second'));
		await captureEditorUpdate(db(), documentId, ydoc, { user: { id: ownerId } });

		const log = await listDocumentUpdates(db(), documentId, teamId);
		expect(log).toHaveLength(2);
		const latest = await reconstructDocumentAt(db(), documentId, teamId);
		expect(tiptapJsonToPlainText(latest!)).toContain('first then second');
		// Reconstruct at the genesis cut shows only the first state.
		const atGenesis = await reconstructDocumentAt(db(), documentId, teamId, log[1]!.seq);
		expect(tiptapJsonToPlainText(atGenesis!)).toContain('first');
		expect(tiptapJsonToPlainText(atGenesis!)).not.toContain('then second');
	});

	it('skips when the document no longer exists', async () => {
		const ydoc = new Y.Doc();
		edit(ydoc, paragraph('x'));
		await expect(
			captureEditorUpdate(db(), '00000000-0000-0000-0000-000000000000', ydoc, {
				user: { id: ownerId },
			})
		).resolves.toBeUndefined();
	});
});
