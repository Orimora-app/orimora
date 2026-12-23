/**
 * Integration tests for the Orimora MCP Server.
 * Spawns the real server via StdioClientTransport and exercises each tool + resource.
 * Requires a running PostgreSQL with test data and a valid API key in env.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { resolve } from 'node:path';

const API_KEY = process.env.ORIMORA_API_KEY;
const LEGACY_VERSION = '2025-11-25';
const MODERN_VERSION = '2026-07-28';

describe.skipIf(!API_KEY)('MCP Server (Integration)', () => {
	let client: Client;

	beforeAll(async () => {
		const transport = new StdioClientTransport({
			command: resolve(process.cwd(), 'node_modules/.bin/tsx'),
			args: ['src/mcp-server/index.ts'],
			env: {
				...process.env,
				ORIMORA_API_KEY: API_KEY!,
				TSX_TSCONFIG_PATH: 'tsconfig.mcp.json',
			},
		});

		client = new Client({ name: 'test-client', version: '1.0.0' });
		await client.connect(transport);
	}, 30_000);

	afterAll(async () => {
		await client?.close();
	});

	// ── Server Info ──

	it('reports correct server name and version', () => {
		const info = client.getServerVersion();
		expect(info).toMatchObject({ name: 'orimora', version: '2.0.0' });
	});

	// ── Tools Discovery ──

	it('lists all registered tools', async () => {
		const { tools } = await client.listTools();
		const names = tools.map((t) => t.name).sort();
		expect(names).toEqual([
			'append_to_document',
			'assign_tags',
			'copy_document',
			'create_document',
			'delete_document',
			'get_document',
			'insert_after_heading',
			'journal_append',
			'list_collections',
			'list_documents',
			'list_documents_updated_since',
			'list_tags',
			'move_document',
			'patch_document',
			'prepend_to_document',
			'quick_capture',
			'recent_activity',
			'remove_tags',
			'restore_document',
			'search_documents',
			'update_document',
			'upload_image',
		]);
	});

	it('each tool has a description and inputSchema', async () => {
		const { tools } = await client.listTools();
		for (const tool of tools) {
			expect(tool.description).toBeTruthy();
			expect(tool.inputSchema).toBeDefined();
		}
	});

	// ── list_collections ──

	it('list_collections returns array with count', async () => {
		const result = await client.callTool({ name: 'list_collections', arguments: {} });
		const data = parseToolResult(result);
		expect(data.count).toBeGreaterThanOrEqual(0);
		expect(Array.isArray(data.collections)).toBe(true);
		if (data.count > 0) {
			expect(data.collections[0]).toHaveProperty('id');
			expect(data.collections[0]).toHaveProperty('name');
		}
	});

	it('list_collections exposes canWrite per collection', async () => {
		const result = await client.callTool({ name: 'list_collections', arguments: {} });
		const data = parseToolResult(result);
		if (data.count === 0) return;
		for (const col of data.collections as Array<{ canWrite: unknown }>) {
			expect(typeof col.canWrite).toBe('boolean');
		}
	});

	// ── list_tags ──

	it('list_tags returns array with count', async () => {
		const result = await client.callTool({ name: 'list_tags', arguments: {} });
		const data = parseToolResult(result);
		expect(data.count).toBeGreaterThanOrEqual(0);
		expect(Array.isArray(data.tags)).toBe(true);
		if (data.count > 0) {
			expect(data.tags[0]).toHaveProperty('id');
			expect(data.tags[0]).toHaveProperty('name');
			expect(data.tags[0]).toHaveProperty('documentCount');
		}
	});

	// ── list_documents ──

	it('list_documents returns documents with pagination metadata', async () => {
		const result = await client.callTool({ name: 'list_documents', arguments: { limit: 5 } });
		const data = parseToolResult(result);
		expect(data.total).toBeGreaterThanOrEqual(0);
		expect(data.count).toBeGreaterThanOrEqual(0);
		expect(Array.isArray(data.documents)).toBe(true);
		if (data.count > 0) {
			const doc = data.documents[0];
			expect(doc).toHaveProperty('id');
			expect(doc).toHaveProperty('title');
			expect(doc).toHaveProperty('updatedAt');
		}
	});

	it('list_documents respects limit parameter', async () => {
		const result = await client.callTool({ name: 'list_documents', arguments: { limit: 1 } });
		const data = parseToolResult(result);
		expect(data.count).toBeLessThanOrEqual(1);
	});

	// ── get_document ──

	it('get_document returns document body as markdown (no TipTap JSON)', async () => {
		const listResult = await client.callTool({
			name: 'list_documents',
			arguments: { limit: 1 },
		});
		const listData = parseToolResult(listResult);
		if (listData.count === 0) return;

		const docId = listData.documents[0].id;
		const result = await client.callTool({ name: 'get_document', arguments: { id: docId } });
		const data = parseToolResult(result);
		expect(data.id).toBe(docId);
		expect(data).toHaveProperty('title');
		expect(data).toHaveProperty('markdown');
		expect(typeof data.markdown).toBe('string');
		expect(data).not.toHaveProperty('content');
		expect(data).toHaveProperty('canWrite');
		expect(typeof data.canWrite).toBe('boolean');
		expect(data).toHaveProperty('breadcrumb');
		expect(data).toHaveProperty('tags');
		expect(Array.isArray(data.breadcrumb)).toBe(true);
		expect(Array.isArray(data.tags)).toBe(true);
	});

	it('get_document returns error for non-existent ID', async () => {
		const result = await client.callTool({
			name: 'get_document',
			arguments: { id: '00000000-0000-0000-0000-000000000000' },
		});
		expect(result.isError).toBe(true);
	});

	// ── search_documents ──

	it('search_documents returns results with snippets', async () => {
		const listResult = await client.callTool({
			name: 'list_documents',
			arguments: { limit: 1 },
		});
		const listData = parseToolResult(listResult);
		if (listData.count === 0) return;

		const title = listData.documents[0].title as string;
		const searchTerm = title.split(' ')[0];

		const result = await client.callTool({
			name: 'search_documents',
			arguments: { query: searchTerm },
		});
		const data = parseToolResult(result);
		expect(data.count).toBeGreaterThanOrEqual(1);
		expect(data.results[0]).toHaveProperty('id');
		expect(data.results[0]).toHaveProperty('title');
		expect(data.results[0]).toHaveProperty('snippet');
	});

	// ── Resource Templates ──

	it('lists resource templates for documents and collections', async () => {
		const { resourceTemplates } = await client.listResourceTemplates();
		const names = resourceTemplates.map((r) => r.name).sort();
		expect(names).toContain('document');
		expect(names).toContain('collection');
	});

	// ── Resource Enumeration ──

	it('enumerates resources (documents + collections)', async () => {
		const { resources } = await client.listResources();
		expect(resources.length).toBeGreaterThanOrEqual(0);
		if (resources.length > 0) {
			expect(resources[0]).toHaveProperty('uri');
			expect(resources[0]).toHaveProperty('name');
		}
	});

	// ── Read Resource ──

	it('reads a document resource by URI', async () => {
		const { resources } = await client.listResources();
		const docResource = resources.find((r) => r.uri.startsWith('orimora://documents/'));
		if (!docResource) return;

		const result = await client.readResource({ uri: docResource.uri });
		expect(result.contents.length).toBeGreaterThanOrEqual(1);
		const content = result.contents[0] as { text: string; mimeType: string };
		expect(content.text).toBeTruthy();
		expect(content.text).toContain('---');
	});

	it('reads a collection resource by URI', async () => {
		const { resources } = await client.listResources();
		const colResource = resources.find((r) => r.uri.startsWith('orimora://collections/'));
		if (!colResource) return;

		const result = await client.readResource({ uri: colResource.uri });
		expect(result.contents.length).toBeGreaterThanOrEqual(1);
		const content = result.contents[0] as { text: string; mimeType: string };
		const parsed = JSON.parse(content.text);
		expect(parsed).toHaveProperty('id');
		expect(parsed).toHaveProperty('name');
		expect(Array.isArray(parsed.documents)).toBe(true);
	});

	// ── Write Tools ──

	it('create_document creates a new document and returns its ID', async () => {
		const result = await client.callTool({
			name: 'create_document',
			arguments: { title: 'MCP Integration Test Doc' },
		});
		const data = parseToolResult(result);
		expect(data).toHaveProperty('id');
		expect(data.title).toBe('MCP Integration Test Doc');
		expect(data).toHaveProperty('createdAt');
	});

	it('update_document modifies title and returns updated data', async () => {
		const createResult = await client.callTool({
			name: 'create_document',
			arguments: { title: 'Before Update' },
		});
		const created = parseToolResult(createResult);

		const updateResult = await client.callTool({
			name: 'update_document',
			arguments: { id: created.id as string, title: 'After Update', emoji: '🔧' },
		});
		const updated = parseToolResult(updateResult);
		expect(updated.id).toBe(created.id);
		expect(updated.title).toBe('After Update');
		expect(updated.emoji).toBe('🔧');
	});

	it('update_document returns error for non-existent document', async () => {
		const result = await client.callTool({
			name: 'update_document',
			arguments: { id: '00000000-0000-0000-0000-000000000000', title: 'nope' },
		});
		expect(result.isError).toBe(true);
	});

	it('create_document with publish flag sets publishedAt', async () => {
		const result = await client.callTool({
			name: 'create_document',
			arguments: { title: 'Published via MCP', publish: true },
		});
		const data = parseToolResult(result);
		expect(data.publishedAt).toBeTruthy();
	});

	// ── Markdown round-trip ──

	it('create_document with markdown renders into the editor and survives get_document', async () => {
		const markdown =
			'# Heading\n\nParagraph with **bold** and [link](https://orimora.com).\n\n- item one\n- item two\n\n```ts\nconst x = 1;\n```\n';

		const createResult = await client.callTool({
			name: 'create_document',
			arguments: { title: 'MCP markdown round-trip', markdown },
		});
		const created = parseToolResult(createResult);
		expect(created).toHaveProperty('id');

		const getResult = await client.callTool({
			name: 'get_document',
			arguments: { id: created.id as string },
		});
		const fetched = parseToolResult(getResult);

		expect(typeof fetched.markdown).toBe('string');
		expect(fetched.markdown).toContain('Heading');
		expect(fetched.markdown).toContain('**bold**');
		expect(fetched.markdown).toContain('item one');
		expect(fetched.markdown).toContain('const x = 1;');
		expect(fetched).not.toHaveProperty('content');
	});

	it('update_document replaces body via markdown', async () => {
		const createResult = await client.callTool({
			name: 'create_document',
			arguments: { title: 'Pre-update', markdown: '# Original\n\nOld content.' },
		});
		const created = parseToolResult(createResult);

		await client.callTool({
			name: 'update_document',
			arguments: {
				id: created.id as string,
				markdown: '# Replaced\n\nNew content with _italic_.',
			},
		});

		const getResult = await client.callTool({
			name: 'get_document',
			arguments: { id: created.id as string },
		});
		const fetched = parseToolResult(getResult);
		expect(fetched.markdown).toContain('Replaced');
		expect(fetched.markdown).toContain('italic');
		expect(fetched.markdown).not.toContain('Original');
	});

	// ── append / prepend / insert_after_heading ──

	it('append_to_document appends markdown after a blank line', async () => {
		const created = parseToolResult(
			await client.callTool({
				name: 'create_document',
				arguments: { title: 'Append test', markdown: '# Intro\n\nFirst.' },
			})
		);

		await client.callTool({
			name: 'append_to_document',
			arguments: { id: created.id as string, markdown: '## Section 2\n\nSecond.' },
		});

		const fetched = parseToolResult(
			await client.callTool({
				name: 'get_document',
				arguments: { id: created.id as string },
			})
		);
		expect(fetched.markdown).toContain('First.');
		expect(fetched.markdown).toContain('## Section 2');
		expect(fetched.markdown).toContain('Second.');
		// Section 2 must appear after First.
		expect(fetched.markdown.indexOf('Second.')).toBeGreaterThan(
			fetched.markdown.indexOf('First.')
		);
	});

	it('prepend_to_document adds markdown before existing content', async () => {
		const created = parseToolResult(
			await client.callTool({
				name: 'create_document',
				arguments: { title: 'Prepend test', markdown: '# Original\n\nBody.' },
			})
		);

		await client.callTool({
			name: 'prepend_to_document',
			arguments: { id: created.id as string, markdown: '> Note added at top.' },
		});

		const fetched = parseToolResult(
			await client.callTool({
				name: 'get_document',
				arguments: { id: created.id as string },
			})
		);
		expect(fetched.markdown.indexOf('Note added at top')).toBeLessThan(
			fetched.markdown.indexOf('Original')
		);
	});

	it('insert_after_heading inserts content directly after matching heading', async () => {
		const created = parseToolResult(
			await client.callTool({
				name: 'create_document',
				arguments: {
					title: 'Insert test',
					markdown:
						'# Overview\n\nIntro paragraph.\n\n## Details\n\nDetails body.\n\n## Notes\n\nNote body.',
				},
			})
		);

		await client.callTool({
			name: 'insert_after_heading',
			arguments: {
				id: created.id as string,
				heading: 'Details',
				markdown: 'Inserted right after Details.',
			},
		});

		const fetched = parseToolResult(
			await client.callTool({
				name: 'get_document',
				arguments: { id: created.id as string },
			})
		);
		const md = fetched.markdown as string;
		const detailsIdx = md.indexOf('## Details');
		const insertedIdx = md.indexOf('Inserted right after Details.');
		const originalBodyIdx = md.indexOf('Details body.');
		expect(detailsIdx).toBeGreaterThanOrEqual(0);
		expect(insertedIdx).toBeGreaterThan(detailsIdx);
		expect(originalBodyIdx).toBeGreaterThan(insertedIdx);
	});

	it('insert_after_heading returns HEADING_NOT_FOUND when no match', async () => {
		const created = parseToolResult(
			await client.callTool({
				name: 'create_document',
				arguments: { title: 'No heading match', markdown: '# Only heading\n\nBody.' },
			})
		);

		const result = await client.callTool({
			name: 'insert_after_heading',
			arguments: {
				id: created.id as string,
				heading: 'Nonexistent',
				markdown: 'should not land',
			},
		});
		expect(result.isError).toBe(true);
		const data = parseToolResult(result);
		expect(data.status).toBe('error');
		expect(data.code).toBe('HEADING_NOT_FOUND');
	});

	it('insert_after_heading matches heading case-insensitively', async () => {
		const created = parseToolResult(
			await client.callTool({
				name: 'create_document',
				arguments: { title: 'Case insensitive', markdown: '## FAQ\n\nQ.' },
			})
		);

		const result = await client.callTool({
			name: 'insert_after_heading',
			arguments: {
				id: created.id as string,
				heading: 'faq',
				markdown: 'A after faq',
			},
		});
		expect(result.isError).toBeFalsy();
	});

	// ── delete_document ──

	it('delete_document without confirm returns a preview and does NOT delete', async () => {
		const created = parseToolResult(
			await client.callTool({
				name: 'create_document',
				arguments: { title: 'Delete preview test', markdown: 'Some body content.' },
			})
		);

		const previewResult = await client.callTool({
			name: 'delete_document',
			arguments: { id: created.id as string },
		});
		const preview = parseToolResult(previewResult);
		expect(preview.status).toBe('confirm_required');
		expect(preview.preview).toHaveProperty('title');
		expect(preview.preview.title).toBe('Delete preview test');
		expect(preview.preview).toHaveProperty('bodyLength');

		// Document must still be retrievable.
		const stillThere = await client.callTool({
			name: 'get_document',
			arguments: { id: created.id as string },
		});
		expect(stillThere.isError).toBeFalsy();
	});

	it('delete_document with confirm=true soft-deletes the document', async () => {
		const created = parseToolResult(
			await client.callTool({
				name: 'create_document',
				arguments: { title: 'Delete confirm test' },
			})
		);

		const deleteResult = await client.callTool({
			name: 'delete_document',
			arguments: { id: created.id as string, confirm: true },
		});
		const data = parseToolResult(deleteResult);
		expect(data.status).toBe('deleted');
		expect(data.id).toBe(created.id);

		// Subsequent get must fail (document is in trash).
		const gone = await client.callTool({
			name: 'get_document',
			arguments: { id: created.id as string },
		});
		expect(gone.isError).toBe(true);
	});
});

// serveStdio picks the era from the client's opening message, so one entry
// point has to serve a client of either generation.
describe.skipIf(!API_KEY)('MCP Server over stdio: protocol eras', () => {
	async function connect(mode: 'auto' | 'legacy'): Promise<Client> {
		const transport = new StdioClientTransport({
			command: resolve(process.cwd(), 'node_modules/.bin/tsx'),
			args: ['src/mcp-server/index.ts'],
			env: {
				...process.env,
				ORIMORA_API_KEY: API_KEY!,
				TSX_TSCONFIG_PATH: 'tsconfig.mcp.json',
			},
		});
		const client = new Client(
			{ name: 'era-test-client', version: '1.0.0' },
			{ versionNegotiation: { mode } }
		);
		await client.connect(transport);
		return client;
	}

	it('should serve the 2026-07-28 revision to a client that asks for it', async () => {
		const client = await connect('auto');
		try {
			expect(client.getNegotiatedProtocolVersion()).toBe(MODERN_VERSION);
			const { tools } = await client.listTools();
			expect(tools.length).toBeGreaterThan(0);
		} finally {
			await client.close();
		}
	}, 30_000);

	it('should still serve a client that opens with the 2025 handshake', async () => {
		const client = await connect('legacy');
		try {
			expect(client.getNegotiatedProtocolVersion()).toBe(LEGACY_VERSION);
			const { tools } = await client.listTools();
			expect(tools.length).toBeGreaterThan(0);
		} finally {
			await client.close();
		}
	}, 30_000);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseToolResult(result: unknown): any {
	const content = (result as { content: Array<{ type: string; text: string }> }).content;
	const text = content?.[0]?.text;
	if (!text) throw new Error('No text content in tool result');
	// eslint-disable-next-line @typescript-eslint/no-unsafe-return
	return JSON.parse(text);
}
