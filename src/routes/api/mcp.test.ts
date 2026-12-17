/**
 * MCP HTTP endpoint: what a client sees on the wire.
 *
 * The endpoint serves two protocol generations. Clients of the 2025 revisions
 * open with `initialize`; clients of 2026-07-28 send every request on its own
 * and may probe with `server/discover`. Both must get through the same
 * authentication, team gate and access rules.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { POST, GET } from './mcp/+server';
import { createKey } from '#lib/server/services/api-key-management.ts';
import { setMcpEnabled } from '#lib/server/services/teams.ts';
import { seedTestTeam, useTestTransaction } from '../../tests/helpers/db';

const ENDPOINT = 'http://localhost/api/mcp';
const LEGACY_VERSION = '2025-11-25';
const MODERN_VERSION = '2026-07-28';
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const TOOL_COUNT = 22;

type Handler = typeof POST;
type JsonRpcReply = {
	result?: Record<string, unknown>;
	error?: { code: number; message: string };
};

describe('MCP HTTP endpoint', () => {
	const { getDb } = useTestTransaction();
	let token: string;
	let disabledTeamToken: string;

	async function seedKey(suffix: string, mcpEnabled: boolean): Promise<string> {
		const db = getDb();
		const seeded = await seedTestTeam(`${suffix}-${Date.now()}`, db);
		await setMcpEnabled(db, seeded.team.id, mcpEnabled);
		const created = await createKey(
			db,
			{
				actor: {
					userId: seeded.user.id,
					teamId: seeded.team.id,
					isSystemAdmin: true,
					capabilities: new Set<never>(),
				},
				ipAddress: null,
			},
			{ name: 'MCP route test', scopes: ['read', 'write'], reach: 'all' }
		);
		if (!created.ok) throw new Error('could not create the test key');
		return created.key.token;
	}

	beforeAll(async () => {
		token = await seedKey('mcp-route', true);
		disabledTeamToken = await seedKey('mcp-route-off', false);
	}, 30_000);

	function call(handler: Handler, request: Request): Promise<Response> {
		const event = { request, locals: { db: getDb() } } as unknown as Parameters<Handler>[0];
		return handler(event) as Promise<Response>;
	}

	function post(
		body: Record<string, unknown>,
		opts: { bearer?: string | null; headers?: Record<string, string> } = {}
	): Promise<Response> {
		const bearer = opts.bearer === undefined ? token : opts.bearer;
		return call(
			POST,
			new Request(ENDPOINT, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Accept: 'application/json, text/event-stream',
					...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
					...opts.headers,
				},
				body: JSON.stringify(body),
			})
		);
	}

	const initialize = {
		jsonrpc: '2.0',
		id: 1,
		method: 'initialize',
		params: {
			protocolVersion: LEGACY_VERSION,
			capabilities: {},
			clientInfo: { name: 'route-test', version: '1.0.0' },
		},
	};

	/** A 2026-07-28 request: no handshake, the version travels with every call. */
	function modern(method: string, params: Record<string, unknown> = {}) {
		return post(
			{
				jsonrpc: '2.0',
				id: 1,
				method,
				params: {
					...params,
					_meta: {
						'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
						'io.modelcontextprotocol/clientCapabilities': {},
						'io.modelcontextprotocol/clientInfo': {
							name: 'route-test',
							version: '1.0.0',
						},
					},
				},
			},
			{
				headers: {
					'MCP-Protocol-Version': MODERN_VERSION,
					'Mcp-Method': method,
					...(typeof params.name === 'string' ? { 'Mcp-Name': params.name } : {}),
				},
			}
		);
	}

	/** The SDK's own client, talking to the route handler instead of a socket. */
	async function sdkClient(mode: 'auto' | 'legacy'): Promise<Client> {
		const transport = new StreamableHTTPClientTransport(new URL(ENDPOINT), {
			requestInit: { headers: { Authorization: `Bearer ${token}` } },
			fetch: (url, init) => call(POST, new Request(url, init)),
		});
		const client = new Client(
			{ name: 'route-test', version: '1.0.0' },
			{ versionNegotiation: { mode } }
		);
		await client.connect(transport);
		return client;
	}

	describe('authentication and team gate', () => {
		it('should challenge a request without a bearer token', async () => {
			const res = await post(initialize, { bearer: null });

			expect(res.status).toBe(HTTP_UNAUTHORIZED);
			expect(res.headers.get('www-authenticate')).toContain('resource_metadata=');
		});

		it('should challenge an unknown token', async () => {
			const res = await post(initialize, { bearer: 'kb_not-a-real-key' });

			expect(res.status).toBe(HTTP_UNAUTHORIZED);
		});

		it('should challenge a 2026-07-28 request without a bearer token', async () => {
			const res = await call(
				POST,
				new Request(ENDPOINT, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'MCP-Protocol-Version': MODERN_VERSION,
						'Mcp-Method': 'server/discover',
					},
					body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover' }),
				})
			);

			expect(res.status).toBe(HTTP_UNAUTHORIZED);
		});

		it('should refuse a team that has MCP switched off', async () => {
			const res = await post(initialize, { bearer: disabledTeamToken });

			expect(res.status).toBe(HTTP_FORBIDDEN);
		});
	});

	describe('clients of the 2025 revisions', () => {
		it('should answer initialize with JSON and the requested version', async () => {
			const res = await post(initialize);
			const body = (await res.json()) as JsonRpcReply;

			expect(res.status).toBe(HTTP_OK);
			expect(res.headers.get('content-type')).toContain('application/json');
			expect(body.result?.protocolVersion).toBe(LEGACY_VERSION);
			expect(res.headers.get('mcp-session-id')).toBeNull();
		});

		it('should list every tool without a session', async () => {
			const res = await post(
				{ jsonrpc: '2.0', id: 2, method: 'tools/list' },
				{ headers: { 'MCP-Protocol-Version': LEGACY_VERSION } }
			);
			const body = (await res.json()) as JsonRpcReply;

			expect(res.status).toBe(HTTP_OK);
			expect(res.headers.get('content-type')).toContain('application/json');
			expect(body.result?.tools).toHaveLength(TOOL_COUNT);
			const tools = body.result?.tools as { name: string; inputSchema: { type?: string } }[];
			expect(tools.filter((tool) => tool.inputSchema.type !== 'object')).toEqual([]);
		});

		it('should call a tool', async () => {
			const res = await post(
				{
					jsonrpc: '2.0',
					id: 3,
					method: 'tools/call',
					params: { name: 'list_collections', arguments: {} },
				},
				{ headers: { 'MCP-Protocol-Version': LEGACY_VERSION } }
			);
			const body = (await res.json()) as JsonRpcReply;

			expect(res.status).toBe(HTTP_OK);
			expect(body.result?.isError).not.toBe(true);
		});

		it('should refuse a version it does not know', async () => {
			const res = await post(
				{ jsonrpc: '2.0', id: 4, method: 'tools/list' },
				{ headers: { 'MCP-Protocol-Version': '2020-01-01' } }
			);

			expect(res.status).toBe(HTTP_BAD_REQUEST);
		});

		it('should answer a GET the way it always did', async () => {
			const res = await call(
				GET as Handler,
				new Request(ENDPOINT, {
					method: 'GET',
					headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
				})
			);
			await res.body?.cancel();

			expect(res.status).toBe(HTTP_OK);
			expect(res.headers.get('content-type')).toContain('text/event-stream');
		});
	});

	describe('clients of 2026-07-28', () => {
		it('should answer the server/discover probe', async () => {
			const res = await modern('server/discover');
			const body = (await res.json()) as JsonRpcReply;

			expect(res.status).toBe(HTTP_OK);
			expect(body.result?.supportedVersions).toContain(MODERN_VERSION);
		});

		it('should list every tool', async () => {
			const res = await modern('tools/list');
			const body = (await res.json()) as JsonRpcReply;

			expect(res.status).toBe(HTTP_OK);
			expect(body.result?.tools).toHaveLength(TOOL_COUNT);
		});

		it('should call a tool with the access of the key', async () => {
			const res = await modern('tools/call', { name: 'list_collections', arguments: {} });
			const body = (await res.json()) as JsonRpcReply;

			expect(res.status).toBe(HTTP_OK);
			expect(body.result?.isError).not.toBe(true);
		});

		it('should refuse a team that has MCP switched off', async () => {
			const res = await post(
				{ jsonrpc: '2.0', id: 1, method: 'server/discover' },
				{
					bearer: disabledTeamToken,
					headers: {
						'MCP-Protocol-Version': MODERN_VERSION,
						'Mcp-Method': 'server/discover',
					},
				}
			);

			expect(res.status).toBe(HTTP_FORBIDDEN);
		});
	});

	describe('the SDK client', () => {
		it('should negotiate 2026-07-28 and reach the tools', async () => {
			const client = await sdkClient('auto');

			const { tools } = await client.listTools();
			const result = await client.callTool({ name: 'list_collections', arguments: {} });

			expect(client.getNegotiatedProtocolVersion()).toBe(MODERN_VERSION);
			expect(tools).toHaveLength(TOOL_COUNT);
			expect(result.isError).not.toBe(true);
		});

		it('should still serve a client that opens with initialize', async () => {
			const client = await sdkClient('legacy');

			const { tools } = await client.listTools();

			expect(client.getNegotiatedProtocolVersion()).toBe(LEGACY_VERSION);
			expect(tools).toHaveLength(TOOL_COUNT);
		});
	});
});
