/**
 * End-to-end tests over the REAL MCP tool path (in-memory transport + the real
 * createMcpServer), covering the acceptance criteria of MCP-A and MCP-C that
 * the unit tests cannot reach: the fidelity guard actually blocking a write,
 * `force` letting it through, and the optimistic lock refusing a stale token.
 */
import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { eq } from 'drizzle-orm';
import { createMcpServer } from './server';
import { createDocument } from '../services/documents';
import { createCollection } from '../services/collections';
import { documents } from '../db/schema';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';
import type { ValidatedApiKey } from '../services/api-keys';

const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

/**
 * Body holding content Markdown cannot represent. Since MD-1…MD-9 callouts,
 * math and mentions round-trip fine — a comment anchor is the remaining case
 * (a position-bound id with no textual form).
 */
const bodyWithCallout = {
	type: 'doc',
	content: [
		para('Ein normaler Absatz.'),
		{
			type: 'paragraph',
			content: [
				{
					type: 'text',
					text: 'kommentierte Stelle',
					marks: [{ type: 'commentMark', attrs: { commentId: 'c-1' } }],
				},
			],
		},
	],
};

function parseResult(result: unknown): { text: string; isError: boolean } {
	const r = result as { content?: Array<{ text?: string }>; isError?: boolean };
	return { text: r.content?.[0]?.text ?? '', isError: r.isError === true };
}

describe('MCP write guards (real tool path)', () => {
	const { getDb } = useTestTransaction();

	async function connect(teamId: string, userId: string) {
		const db = getDb();
		const auth: ValidatedApiKey = {
			id: 'key-1',
			teamId,
			userId,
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
		return client;
	}

	async function setup(label: string, content: object) {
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
			title: 'T',
			content: content as Record<string, unknown>,
		});
		const client = await connect(team.id, user.id);
		return { db, doc, client };
	}

	it('MCP-A: refuses a lossy body replace and leaves the document untouched', async () => {
		const { db, doc, client } = await setup('guard', bodyWithCallout);

		const res = parseResult(
			await client.callTool({
				name: 'update_document',
				arguments: { id: doc.id, markdown: '# Alles neu' },
			})
		);
		expect(res.isError).toBe(true);
		expect(res.text).toContain('commentMark');

		const [row] = await db
			.select({ content: documents.content })
			.from(documents)
			.where(eq(documents.id, doc.id));
		expect(JSON.stringify(row?.content)).toContain('commentMark');
	});

	it('MCP-A: force lets the same call through', async () => {
		const { db, doc, client } = await setup('force', bodyWithCallout);

		const res = parseResult(
			await client.callTool({
				name: 'update_document',
				arguments: { id: doc.id, markdown: '# Alles neu', force: true },
			})
		);
		expect(res.isError).toBe(false);

		const [row] = await db
			.select({ content: documents.content })
			.from(documents)
			.where(eq(documents.id, doc.id));
		expect(JSON.stringify(row?.content)).not.toContain('commentMark');
	});

	it('MCP-A: get_document discloses the fidelity of the body', async () => {
		const { doc, client } = await setup('fidelity', bodyWithCallout);
		const res = parseResult(
			await client.callTool({ name: 'get_document', arguments: { id: doc.id } })
		);
		const payload = JSON.parse(res.text) as {
			bodyFidelity: { markdownLossless: boolean; unsupportedInMarkdown: string[] };
			bodyVersion: number;
		};
		expect(payload.bodyFidelity.markdownLossless).toBe(false);
		expect(payload.bodyFidelity.unsupportedInMarkdown).toContain('commentMark');
		expect(typeof payload.bodyVersion).toBe('number');
	});

	it('MCP-C: a stale expectedBodyVersion is refused without writing', async () => {
		const { db, doc, client } = await setup('lock', { type: 'doc', content: [para('alt')] });

		const [before] = await db
			.select({ bodyVersion: documents.bodyVersion })
			.from(documents)
			.where(eq(documents.id, doc.id));
		const current = before?.bodyVersion ?? 0;

		const res = parseResult(
			await client.callTool({
				name: 'update_document',
				arguments: {
					id: doc.id,
					markdown: 'neuer text',
					expectedBodyVersion: current + 99,
				},
			})
		);
		expect(res.isError).toBe(true);
		expect(res.text).toContain('BODY_VERSION_CONFLICT');

		const [row] = await db
			.select({ text: documents.text, bodyVersion: documents.bodyVersion })
			.from(documents)
			.where(eq(documents.id, doc.id));
		expect(row?.text).toContain('alt');
		expect(row?.bodyVersion).toBe(current);
	});

	it('MCP-C: the current expectedBodyVersion is accepted', async () => {
		const { db, doc, client } = await setup('lock-ok', { type: 'doc', content: [para('alt')] });
		const [before] = await db
			.select({ bodyVersion: documents.bodyVersion })
			.from(documents)
			.where(eq(documents.id, doc.id));
		const current = before?.bodyVersion ?? 0;

		const res = parseResult(
			await client.callTool({
				name: 'update_document',
				arguments: { id: doc.id, markdown: 'neuer text', expectedBodyVersion: current },
			})
		);
		expect(res.isError).toBe(false);
	});

	it('rejects a whitespace-only body instead of reporting a silent success', async () => {
		const { doc, client } = await setup('empty', { type: 'doc', content: [para('alt')] });
		const res = parseResult(
			await client.callTool({
				name: 'update_document',
				arguments: { id: doc.id, markdown: '   ' },
			})
		);
		expect(res.isError).toBe(true);
		expect(res.text).toContain('empty');
	});
});
