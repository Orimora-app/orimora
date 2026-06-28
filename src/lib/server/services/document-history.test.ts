/**
 * Option C Phase 1 — append-only history log. Verifies real y-prosemirror updates
 * round-trip through the log: append → reconstruct any past state by replay,
 * correct author/origin attribution, tenant isolation, and the size guard.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as Y from 'yjs';
import * as ypm from 'y-prosemirror';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import { createCollection } from './collections';
import { createDocument } from './documents';
import { getEditorSchema } from '$lib/editor-schema';
import { applyContentToYDoc, type DocJson } from '$lib/server/collaboration/document-body-service';
import {
	appendDocumentUpdate,
	reconstructDocumentAt,
	listDocumentUpdates,
} from './document-history';
import { tiptapJsonToPlainText } from '$lib/utils/markdown';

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
