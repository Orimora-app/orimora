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
	const sockets = [1, 2].map(() => ({ close: (code: number) => closed.push({ code }) }));
	const flushPendingStores = vi.fn();
	const targets: ShutdownTargets = {
		hocuspocus: {
			documents,
			flushPendingStores,
			getDocumentsCount: () => documents.size,
		},
		sockets,
	};
	return { targets, documents, closed, flushPendingStores };
}

const fast = { timeoutMs: 400, retryAfterMs: 100, pollMs: 10 };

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
});
