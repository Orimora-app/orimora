import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as Y from 'yjs';
import * as updateLog from '#lib/server/services/document-update-log.ts';
import { eq } from 'drizzle-orm';
import { CollabLoadError, loadCollabInitialState } from './collab-load';
import { createDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { documents, documentUpdates, yjsDocuments } from '../db/schema';
import { COLLAB_LOAD_FAILED_REASON } from '#lib/shared/collab-reasons.ts';
import { makeTestActor, seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { CollaborativeBodyError, saveDocumentContent } from '../services/legacy-body-write';
import { listDocumentUpdates, reconstructDocumentAt } from '../services/document-history';
import { tiptapJsonToPlainText } from '#lib/utils/markdown.ts';

/** Minimal TipTap/ProseMirror doc usable as `documents.content`. */
function simpleDoc(text: string): Record<string, unknown> {
	return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

// P0-3 (audit 2026-06-19): the collaboration editor must never load a trashed
// (soft-deleted) document. Crucially, soft-delete does NOT clear the cached
// `yjsDocuments` row, so the guard must hold even after a state cache exists.
describe('loadCollabInitialState — trashed documents are never served (P0-3)', () => {
	const { getDb } = useTestTransaction();

	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('collab-sd-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'Collab-SD', teamId, createdById: userId });
		collectionId = col.id;
	});

	it('serves initial state for a live document', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Live',
			content: simpleDoc('hello'),
		});

		const state = await loadCollabInitialState(db, doc.id);
		expect(state).not.toBeNull();
	});

	it('should record the existing body as a baseline nobody is credited for', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Baseline',
			content: simpleDoc('created with content'),
		});

		await loadCollabInitialState(db, doc.id);

		const log = await listDocumentUpdates(db, doc.id, teamId);
		expect(log).toHaveLength(1);
		expect(log[0]!.origin).toBe('system');
		expect(log[0]!.authorUserId).toBeNull();
		expect(log[0]!.actorKind).toBeNull();
		const body = await reconstructDocumentAt(db, doc.id, teamId);
		expect(tiptapJsonToPlainText(body!)).toContain('created with content');
	});

	it('should record the baseline once, however often the document loads', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Baseline once',
			content: simpleDoc('loaded twice'),
		});

		await loadCollabInitialState(db, doc.id);
		await loadCollabInitialState(db, doc.id);

		expect(await listDocumentUpdates(db, doc.id, teamId)).toHaveLength(1);
	});

	it('should give a document that was opened before the baseline existed one on its next load', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Older state',
			content: simpleDoc('has a state row but no history'),
		});
		await loadCollabInitialState(db, doc.id);
		await db.delete(documentUpdates).where(eq(documentUpdates.documentId, doc.id));

		await loadCollabInitialState(db, doc.id);

		const log = await listDocumentUpdates(db, doc.id, teamId);
		expect(log).toHaveLength(1);
		expect(log[0]!.origin).toBe('system');
	});

	it('should log what an earlier store kept without an entry', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Log behind',
			content: simpleDoc('first'),
		});
		await loadCollabInitialState(db, doc.id);
		// The stored state moves on without a history entry, as after a lost entry.
		const live = new Y.Doc();
		const [row] = await db
			.select({ state: yjsDocuments.state })
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, doc.id));
		expect(row).toBeDefined();
		Y.applyUpdate(live, row?.state ?? new Uint8Array());
		live.getXmlFragment('prosemirror').delete(0, 1);
		await db
			.update(yjsDocuments)
			.set({ state: Buffer.from(Y.encodeStateAsUpdate(live)) })
			.where(eq(yjsDocuments.documentId, doc.id));
		live.destroy();

		await loadCollabInitialState(db, doc.id);

		const log = await listDocumentUpdates(db, doc.id, teamId);
		expect(log).toHaveLength(2);
		expect(log[0]?.origin).toBe('system');
		const body = await reconstructDocumentAt(db, doc.id, teamId);
		expect(tiptapJsonToPlainText(body ?? {})).toBe('');
	});

	it('should add nothing when the log holds more than the stored state', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Log ahead',
			content: simpleDoc('first'),
		});
		await loadCollabInitialState(db, doc.id);
		// The log moves on without the stored state: one more entry than it holds.
		const ahead = new Y.Doc();
		const [row] = await db
			.select({ state: yjsDocuments.state })
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, doc.id));
		Y.applyUpdate(ahead, row?.state ?? new Uint8Array());
		const before = Y.encodeStateVector(ahead);
		ahead.getXmlFragment('prosemirror').insert(0, [new Y.XmlElement('paragraph')]);
		await updateLog.appendDocumentUpdate(db, {
			documentId: doc.id,
			teamId,
			update: Buffer.from(Y.encodeStateAsUpdate(ahead, before)),
			authorUserId: userId,
			origin: 'editor',
		});
		ahead.destroy();

		await loadCollabInitialState(db, doc.id);
		await loadCollabInitialState(db, doc.id);

		expect(await listDocumentUpdates(db, doc.id, teamId)).toHaveLength(2);
	});

	it('should open the document even when its history cannot be written', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'History broken',
			content: simpleDoc('opens anyway'),
		});
		vi.spyOn(updateLog, 'appendDocumentUpdate').mockRejectedValueOnce(
			Object.assign(new Error('check'), { code: '23514' })
		);

		const state = await loadCollabInitialState(db, doc.id);
		vi.restoreAllMocks();

		expect(state).not.toBeNull();
		expect(await listDocumentUpdates(db, doc.id, teamId)).toHaveLength(0);
		// The next load brings the log level.
		await loadCollabInitialState(db, doc.id);
		expect(await listDocumentUpdates(db, doc.id, teamId)).toHaveLength(1);
	});

	it('should record no baseline for an empty document', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Empty',
		});

		await loadCollabInitialState(db, doc.id);
		await loadCollabInitialState(db, doc.id);

		expect(await listDocumentUpdates(db, doc.id, teamId)).toHaveLength(0);
	});

	it('returns null for a soft-deleted document even when a cached Yjs state exists', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Trash',
			content: simpleDoc('secret'),
		});

		// First load builds AND caches the Yjs state in `yjsDocuments`.
		const first = await loadCollabInitialState(db, doc.id);
		expect(first).not.toBeNull();

		// Move to trash — the cached yjs row is intentionally left in place.
		await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, doc.id));

		// Must NOT serve the cached state of a trashed document.
		const after = await loadCollabInitialState(db, doc.id);
		expect(after).toBeNull();
	});

	it('returns null for a non-existent document', async () => {
		const db = getDb();
		const state = await loadCollabInitialState(db, '00000000-dead-beef-0000-000000000002');
		expect(state).toBeNull();
	});

	it('should fail the load instead of serving an empty document when the body cannot be converted', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Unconvertible',
			content: simpleDoc('real text'),
		});
		// A body the editor schema rejects, as an import or an older version may have left it.
		await db
			.update(documents)
			.set({ content: { type: 'doc', content: [{ type: 'node_the_schema_never_had' }] } })
			.where(eq(documents.id, doc.id));

		const load = loadCollabInitialState(db, doc.id);

		await expect(load).rejects.toBeInstanceOf(CollabLoadError);
		await expect(load).rejects.toMatchObject({ reason: COLLAB_LOAD_FAILED_REASON });
		// No state was stored, so the next attempt fails the same way instead of
		// finding an empty state and letting the first keystroke replace the body.
		expect(
			await db.select().from(yjsDocuments).where(eq(yjsDocuments.documentId, doc.id))
		).toHaveLength(0);
	});

	it('should create the state row for an empty document when it loads, so a legacy write is refused from then on', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Empty when opened',
		});

		expect(await loadCollabInitialState(db, doc.id)).toBeNull();

		const rows = await db
			.select()
			.from(yjsDocuments)
			.where(eq(yjsDocuments.documentId, doc.id));
		expect(rows).toHaveLength(1);
		// Without the row, a stdio MCP write could land after the editor loaded the
		// document empty, and the editor's next store would overwrite it.
		await expect(
			saveDocumentContent(
				db,
				makeTestActor({ userId, teamId, isSystemAdmin: true }),
				doc.id,
				simpleDoc('from MCP'),
				'from MCP'
			)
		).rejects.toBeInstanceOf(CollaborativeBodyError);
	});
});
