import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { loadCollabInitialState } from './hocuspocus';
import { createDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { documents } from '../db/schema';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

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
});
