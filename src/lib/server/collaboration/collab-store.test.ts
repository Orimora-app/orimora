import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { prosemirrorJSONToYDoc } from 'y-prosemirror';
import type { Doc as YDoc } from 'yjs';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { documents, yjsDocuments } from '#lib/server/db/schema/index.ts';
import { createDocument } from '#lib/server/services/documents.ts';
import { seedTestTeam, takeFirst, useTestTransaction } from '../../../tests/helpers/db';
import { storeCollabDocument } from './collab-store';

const simpleDoc = (text: string) => ({
	type: 'doc',
	content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

describe('storeCollabDocument (Integration)', () => {
	const { getDb } = useTestTransaction();
	let teamId: string;
	let userId: string;

	beforeAll(async () => {
		const seeded = await seedTestTeam('collab-store-' + Date.now(), getDb());
		teamId = seeded.team.id;
		userId = seeded.user.id;
	}, 30_000);

	const ydocFrom = (json: Record<string, unknown>): YDoc =>
		prosemirrorJSONToYDoc(getEditorSchema(), json, 'prosemirror');

	async function row(id: string) {
		const db = getDb();
		const d = takeFirst(await db.select().from(documents).where(eq(documents.id, id)));
		const [y] = await db.select().from(yjsDocuments).where(eq(yjsDocuments.documentId, id));
		return { doc: d, yjs: y ?? null };
	}

	async function store(id: string, json: Record<string, unknown>, storingUser: string | null) {
		const document = ydocFrom(json);
		try {
			return await storeCollabDocument(getDb(), {
				documentName: id,
				document,
				lastContext: storingUser ? { user: { id: storingUser } } : undefined,
			});
		} finally {
			document.destroy();
		}
	}

	it('should store state, projection and a revision for a change, credited to the storing user', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Store change',
			content: simpleDoc('old body'),
		});
		const src = `/uploads/attachments/${teamId}/stored.png`;

		const result = await store(
			created.id,
			{
				type: 'doc',
				content: [
					{ type: 'paragraph', content: [{ type: 'text', text: 'new body' }] },
					{ type: 'image', attrs: { src } },
				],
			},
			userId
		);

		expect(result).toMatchObject({ status: 'committed', changed: true });
		const after = await row(created.id);
		expect(JSON.stringify(after.doc.content)).toContain(src);
		expect(after.doc.text).toContain('new body');
		expect(after.doc.revision).toBe(created.revision + 1);
		expect(after.doc.bodyVersion).toBeGreaterThan(created.bodyVersion);
		expect(after.doc.lastModifiedById).toBe(userId);
		expect(after.yjs).not.toBeNull();
	});

	it('should store the state but move no counter when nothing changed', async () => {
		const created = await createDocument(getDb(), {
			teamId,
			createdById: userId,
			title: 'Store unchanged',
			content: simpleDoc('same'),
		});

		const result = await store(created.id, simpleDoc('same'), userId);

		expect(result).toMatchObject({ status: 'committed', changed: false });
		const after = await row(created.id);
		expect(after.doc.revision).toBe(created.revision);
		expect(after.doc.bodyVersion).toBe(created.bodyVersion);
		expect(after.yjs).not.toBeNull();
	});

	it('should write nothing for a document in the trash', async () => {
		const db = getDb();
		const created = await createDocument(db, {
			teamId,
			createdById: userId,
			title: 'Store trashed',
			content: simpleDoc('keep me'),
		});
		await db
			.update(documents)
			.set({ deletedAt: new Date() })
			.where(eq(documents.id, created.id));

		const result = await store(created.id, simpleDoc('should not land'), userId);

		expect(result).toBeNull();
		const after = await row(created.id);
		expect(JSON.stringify(after.doc.content)).toContain('keep me');
		expect(after.yjs).toBeNull();
	});

	it('should skip a document that does not exist', async () => {
		expect(await store(crypto.randomUUID(), simpleDoc('x'), userId)).toBeNull();
	});
});
