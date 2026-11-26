/**
 * Shutting the collaboration server down without losing what editors typed
 * (design v3, §5).
 *
 * Hocuspocus keeps a loaded document in memory and stores it 2 to 10 seconds
 * after the last change. A process that ends in that window loses those
 * changes unless no editor holds them any more. So before the HTTP server
 * closes, this:
 *   1. refuses new collaboration connections,
 *   2. closes every collaboration socket itself (`closeConnections()` of
 *      Hocuspocus only sends a close message and leaves the socket open, and an
 *      open upgraded socket keeps `httpServer.close` waiting),
 *   3. runs the pending stores, and
 *   4. waits until no document is loaded. Hocuspocus unloads a document only
 *      when no store is pending or running and its save mutex is free, so an
 *      empty document map means everything is stored.
 * Editors reconnect to the new instance and reconcile in both directions.
 */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { logger } from '#lib/server/logger.ts';
import {
	getCollaborationServer,
	getCollabWss,
	handleCollabUpgrade,
	rejectUpgrade,
} from '#lib/server/collaboration/hocuspocus.ts';

/** WebSocket close code 1012, "Service Restart": the client should reconnect. */
export const SERVICE_RESTART_CODE = 1012;

let shuttingDown = false;

export function isCollabShuttingDown(): boolean {
	return shuttingDown;
}

/** Tests only: the flag is process-wide. */
export function resetCollabShutdownForTests(): void {
	shuttingDown = false;
}

export interface ShutdownTargets {
	hocuspocus: {
		documents: Map<string, unknown>;
		flushPendingStores(): void;
		getDocumentsCount(): number;
	};
	sockets: Iterable<{
		readyState: number;
		close(code: number, reason: string): void;
		terminate(): void;
	}>;
}

export interface ShutdownOptions {
	/** Upper bound for the whole wait. */
	timeoutMs: number;
	/** Flush once more when no document unloaded for this long. */
	retryAfterMs: number;
	pollMs: number;
	/** Sockets that have not finished the close handshake by then are cut. */
	terminateAfterMs: number;
}

const DEFAULTS: ShutdownOptions = {
	timeoutMs: 15_000,
	retryAfterMs: 2_000,
	pollMs: 50,
	terminateAfterMs: 1_000,
};

/** `WebSocket.CLOSED`. */
const CLOSED = 3;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs steps 1 to 4. Resolves with the documents still loaded at the time limit. */
export async function shutdownCollaboration(
	targets: ShutdownTargets,
	options: ShutdownOptions = DEFAULTS
): Promise<{ remaining: string[] }> {
	shuttingDown = true;
	const { hocuspocus } = targets;
	const sockets = [...targets.sockets];
	for (const socket of sockets) socket.close(SERVICE_RESTART_CODE, 'Server restart');
	hocuspocus.flushPendingStores();
	// A close handshake waits for the client; one that is gone (a laptop off
	// the network) would hold its connection, and with it the document, until
	// ws gives up after 30 s. Cut those after a short grace.
	const cutStragglers = setTimeout(() => {
		for (const socket of sockets) if (socket.readyState !== CLOSED) socket.terminate();
	}, options.terminateAfterMs);

	const deadline = Date.now() + options.timeoutMs;
	let lastCount = hocuspocus.getDocumentsCount();
	let lastProgress = Date.now();
	let flushedAgain = false;
	while (hocuspocus.getDocumentsCount() > 0 && Date.now() < deadline) {
		await sleep(options.pollMs);
		const count = hocuspocus.getDocumentsCount();
		if (count < lastCount) {
			lastCount = count;
			lastProgress = Date.now();
		} else if (!flushedAgain && Date.now() - lastProgress >= options.retryAfterMs) {
			// Updates that arrived after the first flush started a new debounce.
			hocuspocus.flushPendingStores();
			flushedAgain = true;
		}
	}

	clearTimeout(cutStragglers);
	const remaining = [...hocuspocus.documents.keys()];
	if (remaining.length > 0) {
		logger.error('Collaboration shutdown timed out with documents still loaded', {
			count: remaining.length,
			documentIds: remaining,
		});
	} else {
		logger.info('Collaboration shut down, every document stored');
	}
	return { remaining };
}

/**
 * Bridges to `server.js`, which lives outside the SvelteKit module graph and
 * cannot import these: the upgrade handler (refusing new connections while
 * shutting down) and the shutdown itself, run before `httpServer.close`.
 */
export function registerCollabBridges(): void {
	const g = globalThis as Record<string, unknown>;
	g.__handleCollabUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
		if (shuttingDown) {
			rejectUpgrade(socket, 503, 'Service Unavailable');
			return;
		}
		handleCollabUpgrade(request, socket, head);
	};
	g.__collabShutdown = async (): Promise<void> => {
		await shutdownCollaboration({
			hocuspocus: getCollaborationServer().hocuspocus,
			sockets: getCollabWss().clients,
		});
	};
}
