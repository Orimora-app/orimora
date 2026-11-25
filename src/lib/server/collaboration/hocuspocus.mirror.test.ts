import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { mirrorYStateToDocumentContent } from './hocuspocus';
import { createDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { documents } from '../db/schema';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import type { Doc as YDoc } from 'yjs';

/** Minimal TipTap/ProseMirror doc usable as `documents.content`. */
function simpleDoc(text: string): Record<string, unknown> {
	return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

/** A doc with a paragraph and an image node, mirroring real editor content. */
function docWithImage(text: string, src: string): Record<string, unknown> {
	return {
		type: 'doc',
		content: [
			{ type: 'paragraph', content: [{ type: 'text', text }] },
			{ type: 'image', attrs: { src } },
		],
	};
}

// C2: the collab store mirror must keep documents.content current from the live
// Yjs state, because loadCollabInitialState prefers the binary state and readers
// (export, git-mirror, search, attachment GC) trust documents.content.
describe('mirrorYStateToDocumentContent (C2)', () => {
	const { getDb } = useTestTransaction();

	let teamId: string;
	let userId: string;
	let collectionId: string;

	beforeAll(async () => {
		const db = getDb();
		const { team, user } = await seedTestTeam('collab-mirror-' + Date.now(), db);
		teamId = team.id;
		userId = user.id;
		const col = await createCollection(db, { name: 'Mirror', teamId, createdById: userId });
		collectionId = col.id;
	});

	async function ydocFrom(json: Record<string, unknown>): Promise<YDoc> {
		const { prosemirrorJSONToYDoc } = await import('y-prosemirror');
		return prosemirrorJSONToYDoc(getEditorSchema(), json, 'prosemirror');
	}

	it('writes the live Yjs content + plaintext into documents.content', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Mirror live',
			content: simpleDoc('old body'),
		});

		const src = `/uploads/attachments/${teamId}/mirrored.png`;
		const ydoc = await ydocFrom(docWithImage('new body', src));
		await mirrorYStateToDocumentContent(db, doc.id, ydoc);
		ydoc.destroy();

		const [row] = await db
			.select({
				content: documents.content,
				text: documents.text,
				revision: documents.revision,
			})
			.from(documents)
			.where(eq(documents.id, doc.id));

		// The new content (including the image src) is now canonical.
		expect(JSON.stringify(row?.content)).toContain(src);
		expect(row?.text).toContain('new body');
		// The mirror is a pure freshness write — it must NOT bump the revision counter.
		expect(row?.revision).toBe(doc.revision);
	});

	it('does not mirror into a soft-deleted (trashed) document', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Mirror trashed',
			content: simpleDoc('keep me'),
		});
		await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, doc.id));

		const ydoc = await ydocFrom(simpleDoc('should not land'));
		await mirrorYStateToDocumentContent(db, doc.id, ydoc);
		ydoc.destroy();

		const [row] = await db
			.select({ content: documents.content })
			.from(documents)
			.where(eq(documents.id, doc.id));
		const json = JSON.stringify(row?.content);
		expect(json).toContain('keep me');
		expect(json).not.toContain('should not land');
	});

	// MCP-C: the mirror must bump `body_version` (the counter external writers
	// use as an optimistic-locking token) while still leaving `revision` alone —
	// that one stays owned by explicit saves, to avoid backlink/revision churn.
	it('bumps bodyVersion but not revision', async () => {
		const db = getDb();
		const doc = await createDocument(db, {
			teamId,
			createdById: userId,
			collectionId,
			title: 'Body version',
			content: simpleDoc('start'),
		});

		const [before] = await db
			.select({ revision: documents.revision, bodyVersion: documents.bodyVersion })
			.from(documents)
			.where(eq(documents.id, doc.id));

		const ydoc = await ydocFrom(simpleDoc('edited in the editor'));
		await mirrorYStateToDocumentContent(db, doc.id, ydoc);
		ydoc.destroy();

		const [after] = await db
			.select({ revision: documents.revision, bodyVersion: documents.bodyVersion })
			.from(documents)
			.where(eq(documents.id, doc.id));

		expect(after?.bodyVersion).toBe((before?.bodyVersion ?? 0) + 1);
		expect(after?.revision).toBe(before?.revision);
	});
});
