/**
 * A3-M-12: per-user live collaboration connection registry + kill-switch.
 *
 * The hocuspocus `onAuthenticate` gate (A3-H-5, A3-M-2) stops a suspended user
 * from opening NEW editing sockets, but an ALREADY-open socket kept editing and
 * receiving updates until its natural disconnect. This registry tracks every
 * live collab connection by userId so suspension / deletion / credential
 * revocation can proactively terminate them.
 *
 * Decoupled from `hocuspocus.ts` (which pulls in the whole collab server) so the
 * kill-switch can be called from plain services without that dependency.
 * Persisted on `globalThis` so it is a single instance across Vite HMR.
 */
import { logger } from '../logger';

/** Minimal shape we need — hocuspocus `Connection.close(event?)` satisfies it. */
interface ClosableConnection {
	close(): void;
}

const REGISTRY_KEY = Symbol.for('orimora.collab-connection-registry');

function registry(): Map<string, Map<string, ClosableConnection>> {
	const g = globalThis as Record<symbol, unknown>;
	if (!g[REGISTRY_KEY]) {
		g[REGISTRY_KEY] = new Map<string, Map<string, ClosableConnection>>();
	}
	return g[REGISTRY_KEY] as Map<string, Map<string, ClosableConnection>>;
}

/** Record a live collab socket for a user (called from the `connected` hook). */
export function registerCollabConnection(
	userId: string,
	socketId: string,
	connection: ClosableConnection
): void {
	const reg = registry();
	let conns = reg.get(userId);
	if (!conns) {
		conns = new Map();
		reg.set(userId, conns);
	}
	conns.set(socketId, connection);
}

/** Drop a closed socket (called from the `onDisconnect` hook). */
export function unregisterCollabConnection(userId: string, socketId: string): void {
	const reg = registry();
	const conns = reg.get(userId);
	if (!conns) return;
	conns.delete(socketId);
	if (conns.size === 0) reg.delete(userId);
}

/**
 * A3-M-12: force-close every live collab socket for a user. Invoked by the
 * suspend / delete / credential-revoke kill-switch so a deprovisioned user stops
 * editing and receiving updates immediately, not at the next natural disconnect.
 * Returns the number of sockets closed.
 */
export function terminateUserCollabConnections(userId: string): number {
	const reg = registry();
	const conns = reg.get(userId);
	if (!conns || conns.size === 0) return 0;

	let closed = 0;
	for (const [socketId, connection] of conns) {
		try {
			connection.close();
			closed++;
		} catch (err) {
			logger.warn('Failed to close collab connection', { userId, socketId, error: err });
		}
	}
	// The onDisconnect hook will also clean up, but clear eagerly so a failed
	// close cannot leave a stale entry that blocks future GC.
	reg.delete(userId);
	if (closed > 0) {
		logger.info('Terminated live collab connections', { userId, closed });
	}
	return closed;
}

/** Test/diagnostic helper: number of live sockets currently tracked for a user. */
export function countCollabConnections(userId: string): number {
	return registry().get(userId)?.size ?? 0;
}
