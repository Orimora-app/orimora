#!/usr/bin/env node
/**
 * Orimora MCP Server – stdio entrypoint
 *
 * Exposes team knowledge base as MCP tools + resources for
 * Claude Desktop, Cursor, and other MCP-compatible clients.
 *
 * Auth: API key via ORIMORA_API_KEY env variable.
 * Transport: stdio (spawned as child process by client).
 *
 * Usage:
 *   ORIMORA_API_KEY=kb_... npx tsx --tsconfig tsconfig.mcp.json src/mcp-server/index.ts
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { getDb } from '#lib/server/db/index.ts';
import { validateApiKey } from '#lib/server/services/api-keys.ts';
import { createMcpServer } from '#lib/server/mcp/server.ts';
import {
	createGuardedLegacyBodyService,
	createRemoteBodyService,
} from '#lib/server/mcp/body-service.ts';

const ORIMORA_API_KEY = process.env.ORIMORA_API_KEY;
if (!ORIMORA_API_KEY) {
	process.stderr.write('ORIMORA_API_KEY environment variable is required\n');
	process.exit(1);
}

async function main() {
	const db = getDb();
	const auth = await validateApiKey(db, ORIMORA_API_KEY!);
	if (!auth) {
		process.stderr.write('Invalid API key – check ORIMORA_API_KEY\n');
		process.exit(1);
	}

	// stdio runs in a separate process from the Hocuspocus authority, so it must
	// NOT open its own collaboration server. With ORIMORA_API_URL set, body writes
	// are forwarded to the app's internal RPC endpoint (CRDT-consistent, works on
	// collaborative docs); without it, fall back to the guarded-legacy service
	// (direct write, refuses collaborative docs).
	const apiUrl = process.env.ORIMORA_API_URL;
	const bodyService = apiUrl
		? createRemoteBodyService({ apiUrl, apiKey: ORIMORA_API_KEY! })
		: createGuardedLegacyBodyService(db);
	const { server, accessMap } = await createMcpServer(db, auth, { bodyService });
	process.stderr.write(
		`[orimora-mcp] body writes: ${
			apiUrl
				? `remote RPC → ${apiUrl}`
				: 'guarded-legacy (set ORIMORA_API_URL to enable writes on collaborative docs)'
		}\n`
	);

	const modeLabel = accessMap.restrictedMode
		? `restricted (${accessMap.collections.size} collections, ${accessMap.documents.size} doc overrides)`
		: 'unrestricted (full team access)';
	process.stderr.write(
		`[orimora-mcp] Authenticated: team=${auth.teamId}, scopes=${auth.scopes.join(',')}, mode=${modeLabel}\n`
	);

	const transport = new StdioServerTransport();
	await server.connect(transport);
	process.stderr.write('[orimora-mcp] Server running on stdio\n');
}

main().catch((err) => {
	process.stderr.write(
		`[orimora-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`
	);
	process.exit(1);
});
