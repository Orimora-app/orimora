import { describe, it, expect, vi, afterEach } from 'vitest';
import {
	SERVICE_RESTART_CODE,
	isCollabShuttingDown,
	resetCollabShutdownForTests,
	shutdownCollaboration,
	type ShutdownTargets,
} from './collab-shutdown';

/** A collab server whose documents unload as the test says. */
function fakeTargets(documentNames: string[]) {
	const documents = new Map(documentNames.map((name) => [name, {}]));
	const closed: Array<{ code: number }> = [];
	const sockets = [1, 2].map(() => {
		const socket = {
			readyState: 1,
			terminated: false,
			close: (code: number) => void closed.push({ code }),
			terminate: () => {
				socket.terminated = true;
				socket.readyState = 3;
			},
		};
		return socket;
	});
	const flushPendingStores = vi.fn();
	const targets: ShutdownTargets = {
		hocuspocus: {
			documents,
			flushPendingStores,
			getDocumentsCount: () => documents.size,
		},
		sockets,
	};
	return { targets, documents, closed, flushPendingStores, sockets };
}

const fast = { timeoutMs: 400, retryAfterMs: 100, pollMs: 10, terminateAfterMs: 50 };

describe('shutdownCollaboration', () => {
	afterEach(() => {
		resetCollabShutdownForTests();
	});

	it('should close every socket as a service restart and flush pending stores', async () => {
		const { targets, closed, flushPendingStores } = fakeTargets([]);

		await shutdownCollaboration(targets, fast);

		expect(closed).toEqual([{ code: SERVICE_RESTART_CODE }, { code: SERVICE_RESTART_CODE }]);
		expect(flushPendingStores).toHaveBeenCalled();
		expect(isCollabShuttingDown()).toBe(true);
	});

	it('should wait until every document is stored and unloaded', async () => {
		const { targets, documents } = fakeTargets(['a', 'b']);
		setTimeout(() => documents.delete('a'), 30);
		setTimeout(() => documents.delete('b'), 60);

		const result = await shutdownCollaboration(targets, fast);

		expect(result.remaining).toEqual([]);
	});

	it('should flush once more when nothing moves for a while', async () => {
		const { targets, documents, flushPendingStores } = fakeTargets(['late']);
		// The document unloads only after the second flush.
		flushPendingStores.mockImplementation(() => {
			if (flushPendingStores.mock.calls.length === 2) setTimeout(() => documents.clear(), 10);
		});

		const result = await shutdownCollaboration(targets, fast);

		expect(flushPendingStores).toHaveBeenCalledTimes(2);
		expect(result.remaining).toEqual([]);
	});

	it('should give up at the time limit and name what is still loaded', async () => {
		const { targets } = fakeTargets(['stuck']);
		const started = Date.now();

		const result = await shutdownCollaboration(targets, fast);

		expect(result.remaining).toEqual(['stuck']);
		expect(Date.now() - started).toBeLessThan(fast.timeoutMs + 200);
	});

	it('should cut sockets that do not answer the close handshake', async () => {
		const { targets, documents, sockets } = fakeTargets(['held by a dead client']);
		// The document unloads once its last socket is really gone.
		const watch = setInterval(() => {
			if (sockets.every((s) => s.terminated)) documents.clear();
		}, 5);

		const result = await shutdownCollaboration(targets, fast);
		clearInterval(watch);

		expect(sockets.every((s) => s.terminated)).toBe(true);
		expect(result.remaining).toEqual([]);
	});
});
