/**
 * A document in the trash is out of reach for work over MCP: reading it and
 * every write tool refuse and point to restore_document. Only restore_document
 * and delete_document still accept it. Runs over the real tool path.
 */
import { describe, it, expect } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import { createMcpServer } from './server';
import { createDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { documents } from '../db/schema';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import type { ValidatedApiKey } from '../services/api-keys';

const BODY = {
	type: 'doc',
	content: [
		{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Notes' }] },
		{ type: 'paragraph', content: [{ type: 'text', text: 'Original paragraph.' }] },
	],
};

/** A 1x1 transparent PNG. */
const PNG_BASE64 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function parseResult(result: unknown): { text: string; isError: boolean } {
	const r = result as { content?: Array<{ text?: string }>; isError?: boolean };
	return { text: r.content?.[0]?.text ?? '', isError: r.isError === true };
}

describe('MCP tools on a trashed document (real tool path)', () => {
	const { getDb } = useTestTransaction();

	async function setupTrashed(label: string) {
		const db = getDb();
		const { team, user } = await seedTestTeam(`${label}-${Date.now()}`, db);
		const col = await createCollection(db, {
			name: 'C',
			teamId: team.id,
			createdById: user.id,
		});
		const doc = await createDocument(db, {
			teamId: team.id,
			createdById: user.id,
			collectionId: col.id,
			title: 'Trashed',
			content: BODY,
		});
		const auth = {
			id: 'key-1',
			teamId: team.id,
			userId: user.id,
			name: 'test',
			scopes: ['read', 'write'],
			collectionIds: null,
			documentIds: null,
			publishedOnly: false,
		} as unknown as ValidatedApiKey;
		const { server } = await createMcpServer(db, auth);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: 'test', version: '1.0.0' });
		await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);

		const deleted = parseResult(
			await client.callTool({
				name: 'delete_document',
				arguments: { id: doc.id, confirm: true },
			})
		);
		expect(deleted.isError).toBe(false);
		return { db, doc, col, client };
	}

	async function storedRow(db: ReturnType<typeof getDb>, id: string) {
		const [row] = await db
			.select({
				title: documents.title,
				content: documents.content,
				collectionId: documents.collectionId,
			})
			.from(documents)
			.where(eq(documents.id, id));
		return row;
	}

	it('should refuse get_document and point to restore_document', async () => {
		const { doc, client } = await setupTrashed('get');

		const res = parseResult(
			await client.callTool({ name: 'get_document', arguments: { id: doc.id } })
		);

		expect(res.isError).toBe(true);
		expect(res.text).toContain('restore_document');
		expect(res.text).not.toContain('Original paragraph');
	});

	it('should not serve the trashed document as a resource', async () => {
		const { doc, client } = await setupTrashed('resource');

		const res = await client.readResource({ uri: `orimora://documents/${doc.id}` });

		const text = (res.contents[0] as { text?: string }).text ?? '';
		expect(text).toContain('restore_document');
		expect(text).not.toContain('Original paragraph');
	});

	it.each([
		['update_document', (id: string) => ({ id, title: 'Renamed' })],
		['update_document', (id: string) => ({ id, markdown: 'Replaced body.' })],
		['append_to_document', (id: string) => ({ id, markdown: 'Appended.' })],
		['prepend_to_document', (id: string) => ({ id, markdown: 'Prepended.' })],
		['insert_after_heading', (id: string) => ({ id, heading: 'Notes', markdown: 'Inserted.' })],
		[
			'patch_document',
			(id: string) => ({ id, oldStr: 'Original paragraph.', newStr: 'Patched.' }),
		],
		['assign_tags', (id: string) => ({ documentId: id, tags: ['x'], createIfMissing: true })],
		['copy_document', (id: string) => ({ id })],
		[
			'upload_image',
			(id: string) => ({ documentId: id, filename: 'dot.png', dataBase64: PNG_BASE64 }),
		],
	])('should refuse %s and leave the document unchanged', async (name, args) => {
		const { db, doc, client } = await setupTrashed(name);
		const before = await storedRow(db, doc.id);

		const res = parseResult(await client.callTool({ name, arguments: args(doc.id) }));

		expect(res.isError).toBe(true);
		expect(res.text).toContain('restore_document');
		expect(await storedRow(db, doc.id)).toEqual(before);
	});

	it('should refuse move_document', async () => {
		const { db, doc, col, client } = await setupTrashed('move');

		const res = parseResult(
			await client.callTool({
				name: 'move_document',
				arguments: { id: doc.id, collectionId: col.id },
			})
		);

		expect(res.isError).toBe(true);
		expect(res.text).toContain('restore_document');
		expect((await storedRow(db, doc.id))?.collectionId).toBe(col.id);
	});

	it('should report a second delete as already deleted', async () => {
		const { doc, client } = await setupTrashed('redelete');

		const res = parseResult(
			await client.callTool({
				name: 'delete_document',
				arguments: { id: doc.id, confirm: true },
			})
		);

		expect(res.isError).toBe(false);
		expect(res.text).toContain('already_deleted');
	});

	it('should make the document readable again after restore_document', async () => {
		const { doc, client } = await setupTrashed('restore');

		const restored = parseResult(
			await client.callTool({ name: 'restore_document', arguments: { id: doc.id } })
		);
		const res = parseResult(
			await client.callTool({ name: 'get_document', arguments: { id: doc.id } })
		);

		expect(restored.isError).toBe(false);
		expect(res.isError).toBe(false);
		expect(res.text).toContain('Original paragraph');
	});
});
