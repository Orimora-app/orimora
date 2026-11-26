/**
 * Custom production server entry for Orimora.
 *
 * Replaces `node build` (adapter-node default entry) with a server that:
 * 1. Serves the SvelteKit app via the built handler
 * 2. Handles WebSocket upgrades on /collab for real-time collaboration
 *
 * Usage:
 *   NODE_ENV=production node --env-file=.env server.js
 *   # or with dotenv:
 *   NODE_ENV=production node -r dotenv/config server.js
 */

import { createServer } from 'node:http';
import { readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handler } from './build/handler.js';

const PORT = parseInt(process.env.PORT ?? '3000', 10);
const HOST = process.env.HOST ?? '0.0.0.0';

/**
 * OAuth token/revocation endpoints vs. SvelteKit's global CSRF origin check.
 *
 * Kit's `respond()` rejects cross-site form-encoded POSTs with a 403 BEFORE
 * any hook or route runs (respond.js: `Cross-site POST form submissions are
 * forbidden`). RFC 6749/7009 mandate `application/x-www-form-urlencoded` for
 * these endpoints, and MCP clients (claude.ai et al.) call them
 * server-to-server WITHOUT an Origin header — `csrf.trustedOrigins` cannot
 * help, it only matches PRESENT origins. Kit offers no per-route opt-out.
 *
 * These two endpoints are NOT cookie-authenticated (PKCE / token secrets do
 * the authentication), so the CSRF origin check protects nothing here.
 * Aligning the Origin header for exactly these paths lets Kit's check pass
 * while it keeps protecting every cookie-based form action in the app.
 *
 * NB: this "worked" before v0.1.0-beta.27 only by accident — the image was
 * built with NODE_ENV=development, which disabled Kit's CSRF check entirely.
 */
const CSRF_EXEMPT_PATHS = new Set(['/oauth/token', '/oauth/revoke']);
const csrfExemptHandler = (req, res) => {
	if (req.method === 'POST') {
		const path = (req.url ?? '').split('?')[0];
		if (CSRF_EXEMPT_PATHS.has(path)) {
			const proto = req.headers['x-forwarded-proto'] ?? 'http';
			req.headers.origin = process.env.ORIGIN ?? `${proto}://${req.headers.host}`;
		}
	}
	return handler(req, res);
};

const httpServer = createServer(csrfExemptHandler);

/** @param {string} level @param {string} message @param {Record<string,unknown>} [ctx] */
function log(level, message, ctx) {
	const entry = { level, message, ...ctx, timestamp: new Date().toISOString() };
	const out = level === 'error' ? console.error : console.info;
	out(JSON.stringify(entry));
}

// Surface the client-IP-resolution config at boot (F-15-002 verification).
// Without ADDRESS_HEADER set, adapter-node falls back to socket.remoteAddress,
// which behind a reverse-proxy is always the proxy peer-IP. That collapses
// every per-IP rate-limit bucket to a single global bucket — a single
// brute-forcer would then lock out every other user. Logging the resolved
// values once at boot makes regressions visible during deploy review.
const addressHeader = process.env.ADDRESS_HEADER || '';
const xffDepth = parseInt(process.env.XFF_DEPTH ?? '1', 10);
if (process.env.NODE_ENV === 'production' && !addressHeader) {
	log('warn', 'ADDRESS_HEADER is not set — getClientAddress() will return the upstream peer-IP', {
		impact: 'unauthenticated rate-limits become global (Login, OAuth, Passkey, Magic-Link)',
		fix: 'set ADDRESS_HEADER=X-Forwarded-For (and XFF_DEPTH=1 or the depth of your proxy chain)',
		finding: 'F-15-002',
	});
} else {
	log('info', 'Client-IP resolution configured', {
		addressHeader: addressHeader || '(socket.remoteAddress fallback)',
		xffDepth,
	});
}

httpServer.on('upgrade', (request, socket, head) => {
	if (!request.url?.startsWith('/collab')) return;

	/** @type {Function | undefined} */
	const handleUpgrade = globalThis.__handleCollabUpgrade;
	if (handleUpgrade) {
		handleUpgrade(request, socket, head);
	} else {
		log('error', 'handleCollabUpgrade not yet available');
		socket.destroy();
	}
});

// F-22-011: clean up git-mirror temp directories left by SIGKILL / OOM kills.
// try/finally in the mirror service only runs on clean exits — hard kills leave
// /tmp/orimora-git-* directories (possibly including credential files with PATs).
// This runs once at boot, before any request is served.
(async () => {
	try {
		const entries = await readdir(tmpdir());
		const stale = entries.filter((e) => e.startsWith('orimora-git-'));
		await Promise.all(
			stale.map((e) => rm(join(tmpdir(), e), { recursive: true, force: true }))
		);
		if (stale.length > 0) {
			log('info', 'Boot cleanup: removed stale git-mirror tmpdirs', { count: stale.length });
		}
	} catch (err) {
		log('warn', 'Boot cleanup failed (non-fatal)', {
			error: err instanceof Error ? err.message : String(err),
		});
	}
})();

httpServer.listen(PORT, HOST, () => {
	log('info', 'Orimora server started', { host: HOST, port: PORT });
});

// F-22-001: Graceful-shutdown handler.
//
// Without this, every Coolify/Docker deploy SIGTERMs the container,
// waits stopTimeout (default 10 s), then SIGKILLs. BullMQ workers
// running mid-job are torn down hard: half-sent emails, dangling
// `pending` webhook-delivery rows, partial pg_dump output files,
// Yjs Hocuspocus connections that drop without sync-flush.
//
// The drain sequence:
//   1. Store every open collaborative document and close the collab sockets
//      (__collabShutdown, design v3 §5). First, because an open upgraded socket
//      keeps httpServer.close waiting and the pending stores would never run.
//   2. Stop accepting new HTTP requests (httpServer.close). Idle keep-alive
//      sockets close at once; long streams (SSE for MCP and AI chat) get
//      CONNECTION_DRAIN_MS, then they are cut so the shutdown can go on.
//   3. Run the bridged shutdown (closes BullMQ workers + nodemailer
//      pool). Workers' close() blocks until the active job completes.
//   4. Exit cleanly so the orchestrator records a successful shutdown.
//
// SHUTDOWN_TIMEOUT_MS caps the drain so a stuck job cannot block the
// deploy forever. After the timeout we hard-exit — operator pain is
// preferable to indefinite hang. Coolify/docker-compose must be
// configured with stop_grace_period >= SHUTDOWN_TIMEOUT_MS (we default
// to 60 s; the docker-compose default of 10 s is too short for an
// in-progress pg_dump).
const SHUTDOWN_TIMEOUT_MS = parseInt(process.env.SHUTDOWN_TIMEOUT_MS ?? '60000', 10);
const CONNECTION_DRAIN_MS = 5000;
let shuttingDown = false;

/** @param {NodeJS.Signals} signal */
async function gracefulShutdown(signal) {
	if (shuttingDown) return;
	shuttingDown = true;
	log('info', 'Graceful shutdown initiated', { signal, timeoutMs: SHUTDOWN_TIMEOUT_MS });

	const hardExit = setTimeout(() => {
		log('error', 'Shutdown timeout exceeded — forcing exit', {
			timeoutMs: SHUTDOWN_TIMEOUT_MS,
		});
		process.exit(1);
	}, SHUTDOWN_TIMEOUT_MS);
	hardExit.unref(); // don't keep the event loop alive just for the timer

	try {
		/** @type {(() => Promise<void>) | undefined} */
		const collabShutdown = globalThis.__collabShutdown;
		if (collabShutdown) {
			try {
				await collabShutdown();
				log('info', 'Collaboration server drained');
			} catch (err) {
				log('error', 'Collaboration shutdown failed', {
					error: err instanceof Error ? err.message : String(err),
				});
			}
		} else {
			log(
				'warn',
				'__collabShutdown not registered — open documents may lose their last edits'
			);
		}

		await new Promise((resolve) => {
			httpServer.close(resolve);
			httpServer.closeIdleConnections();
			setTimeout(() => httpServer.closeAllConnections(), CONNECTION_DRAIN_MS).unref();
		});
		log('info', 'HTTP server closed');

		/** @type {(() => Promise<void>) | undefined} */
		const shutdown = globalThis.__gracefulShutdown;
		if (shutdown) {
			await shutdown();
			log('info', 'Background workers and SMTP transporter drained');
		} else {
			log('warn', '__gracefulShutdown not registered — workers may be torn down hard');
		}

		clearTimeout(hardExit);
		process.exit(0);
	} catch (err) {
		log('error', 'Shutdown error', { error: err instanceof Error ? err.message : String(err) });
		clearTimeout(hardExit);
		process.exit(1);
	}
}

process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
