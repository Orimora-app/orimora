/**
 * MCP HTTP Endpoint – Streamable HTTP transport
 *
 * POST /api/mcp   → MCP messages (JSON-RPC)
 * GET  /api/mcp   → SSE stream for server-initiated messages
 * DELETE /api/mcp → Session cleanup
 *
 * Auth: Bearer token (API key starting with `kb_`)
 * Gate: Team must have mcpEnabled = true
 */

import type { RequestHandler } from '@sveltejs/kit';
import type { DB } from '#lib/server/db/index.ts';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { validateApiKey } from '#lib/server/services/api-keys.ts';
import { isMcpEnabled } from '#lib/server/services/teams.ts';
import { isMcpOAuthEnabled } from '#lib/server/config.ts';
import { protectedResourceMetadataUrl } from '#lib/server/auth/oauth/discovery.ts';
import { validateOAuthAccessToken } from '#lib/server/auth/oauth/validate-token.ts';
import { createMcpServer } from '#lib/server/mcp/server.ts';
import { createInProcessBodyService } from '#lib/server/mcp/body-service.ts';
import { addSseHeartbeat } from '#lib/server/mcp/sse-heartbeat.ts';
import { logger } from '#lib/server/logger.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';

/**
 * Per-API-key rate cap on MCP HTTP requests (F-08-006; raised from 60
 * to 240 by F-08-006b after Production reproduction 2026-05-16).
 *
 * Operational throttle, NOT a cost gate — every MCP request triggers at
 * least one DB query (`accessMap` lookup) and may chain into expensive
 * tool calls. A misbehaving or runaway client can hammer the surface
 * thousands of times per second otherwise.
 *
 * 60/min was the initial Pkg-08 set, but real-world Claude-Desktop and
 * Cursor reconnect behaviour produces bursts well above that: every
 * app-lifecycle event (tab switch, hibernation wake, MCP tab focus)
 * re-runs the full handshake (initialize + notifications/initialized +
 * tools/list + resources/list = 4 req). The current fixed-window counter
 * (rate-limit.ts: INCR + EXPIRE) does not absorb bursts — 60 req in the
 * first seconds of a 60s window leaves the rest of the window blocked,
 * which surfaces as `MCP server disconnected` in the client UI even
 * though no abuse has occurred. F-08-006c (SSE long-poll cut by the
 * reverse proxy after ~30s) amplifies the reconnect-storm and was a
 * primary driver of the 429-cascade we observed.
 *
 * 240/min keeps the anti-DoS contract (anything beyond is a runaway
 * client) while leaving comfortable headroom for legitimate Init-Bursts
 * + reconnect-storms triggered by network/proxy churn. The structural
 * fix (token-bucket or per-method buckets) is tracked as F-08-006b's
 * follow-up sprint — this is the bounded quick-win.
 *
 * Default fail-OPEN policy is deliberate: this is not a security gate
 * (auth + capability checks are upstream) and a Redis outage should not
 * take MCP offline for legitimate clients. If the operator wants the
 * stricter contract, they can flip the setting in code; the dedicated
 * "Rate limiter Redis unavailable" log fires either way.
 */
const MCP_RATE_LIMIT_MAX = 240;
const MCP_RATE_LIMIT_WINDOW_SEC = 60;

function jsonError(status: number, message: string): Response {
	return new Response(JSON.stringify({ error: message }), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

/**
 * RFC 6750 §3 `WWW-Authenticate` response for the MCP endpoint.
 *
 * MCP-Spec 2025-06-18 §3 requires `WWW-Authenticate` on 401 to indicate the
 * auth scheme. When `MCP_OAUTH_ENABLED` (default) the header carries
 * `resource_metadata=<RFC 9728 doc URL>` so spec-compliant clients (Claude
 * mobile, claude.ai Custom Connectors) discover the OAuth flow. When OAuth is
 * disabled the parameter is OMITTED (F-13-002) — telling clients "Bearer-only,
 * no OAuth discovery", which avoids the reconnect-storm seen in prod logs.
 */
function bearerUnauthorized(message: string): Response {
	const params = [
		'realm="orimora-mcp"',
		'error="invalid_token"',
		// HTTP header values are ByteString (Latin-1): every char must be <= 255.
		// A non-ASCII char here (e.g. the ellipsis U+2026) makes `new Response`
		// throw a TypeError → 500 instead of the 401 challenge. Keep it ASCII.
		'error_description="Authorization required: Bearer kb_... API key or an MCP OAuth token"',
	];
	if (isMcpOAuthEnabled()) {
		params.push(`resource_metadata="${protectedResourceMetadataUrl()}"`);
	}
	return new Response(JSON.stringify({ error: message }), {
		status: 401,
		headers: {
			'Content-Type': 'application/json',
			'WWW-Authenticate': `Bearer ${params.join(', ')}`,
		},
	});
}

async function handleMcpRequest(request: Request, db: DB): Promise<Response> {
	const authHeader = request.headers.get('authorization');
	if (!authHeader?.startsWith('Bearer ')) {
		return bearerUnauthorized('Missing or invalid Authorization header. Use: Bearer kb_...');
	}

	const token = authHeader.slice(7);
	// Two auth paths: legacy `kb_…` API keys and MCP OAuth `mcp_…` access tokens.
	// Both resolve to the same ValidatedApiKey shape. An unknown prefix falls
	// through to validateApiKey (returns null → 401).
	const auth = token.startsWith('mcp_')
		? await validateOAuthAccessToken(db, token)
		: await validateApiKey(db, token);
	if (!auth) {
		return bearerUnauthorized('Invalid or expired token');
	}
	const authType = token.startsWith('mcp_') ? 'oauth' : 'api_key';

	const mcpActive = await isMcpEnabled(db, auth.teamId);
	if (!mcpActive) {
		return jsonError(
			403,
			'MCP endpoint is disabled for this team. Enable it in Settings → Developers.'
		);
	}

	const { allowed } = await checkRateLimit(`mcp:${auth.id}`, {
		max: MCP_RATE_LIMIT_MAX,
		window: MCP_RATE_LIMIT_WINDOW_SEC,
	});
	if (!allowed) {
		logger.warn('MCP rate limit exceeded', {
			authId: auth.id,
			authType,
			teamId: auth.teamId,
			max: MCP_RATE_LIMIT_MAX,
			windowSeconds: MCP_RATE_LIMIT_WINDOW_SEC,
		});
		return jsonError(
			429,
			`MCP rate limit exceeded. Max ${MCP_RATE_LIMIT_MAX} requests per minute per API key.`
		);
	}

	try {
		// HTTP-MCP runs in the app process with the Hocuspocus authority, so body
		// writes go through the in-process Body-Command Port (CRDT-consistent).
		const { server } = await createMcpServer(db, auth, {
			bodyService: createInProcessBodyService(db),
		});

		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true,
		});

		transport.onerror = (err) => {
			logger.error('MCP transport error', { error: err.message, teamId: auth.teamId });
		};

		await server.connect(transport);

		const response = await transport.handleRequest(request);

		// F-08-006c: wrap SSE responses with a 15s keep-alive heartbeat so
		// idle long-polls aren't closed by intermediary proxies (Cloudflare,
		// Traefik, undici headersTimeout). No-op for JSON responses — the
		// helper checks content-type itself.
		return addSseHeartbeat(response);
	} catch (err) {
		logger.error('MCP request failed', {
			error: err instanceof Error ? err.message : String(err),
			teamId: auth.teamId,
		});
		return jsonError(500, 'Internal MCP error');
	}
}

export const POST: RequestHandler = async ({ request, locals }) => {
	return handleMcpRequest(request, locals.db);
};

export const GET: RequestHandler = async ({ request, locals }) => {
	return handleMcpRequest(request, locals.db);
};

export const DELETE: RequestHandler = async ({ request, locals }) => {
	return handleMcpRequest(request, locals.db);
};
