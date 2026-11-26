import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import * as Y from 'yjs';
import {
	LocalBuffer,
	deleteAllBuffersOnDevice,
	deleteBuffers,
	hasUnsentChangesOnDevice,
	type BufferConflict,
} from './local-buffer';
import { PersistenceTracker } from '../collab-persistence';

/** In-memory `localStorage` and, where Node lacks them, Web Locks. */
beforeAll(() => {
	const data = new Map<string, string>();
	(globalThis as Record<string, unknown>).window = {
		localStorage: {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => void data.set(k, v),
		},
	};
	if (typeof navigator.locks?.request !== 'function') {
		const held = new Set<string>();
		const locks = {
			async request(
				name: string,
				options: { ifAvailable?: boolean },
				callback: (lock: unknown) => unknown
			) {
				if (held.has(name)) {
					if (options.ifAvailable) return callback(null);
					while (held.has(name)) await new Promise((r) => setTimeout(r, 5));
				}
				held.add(name);
				try {
					return await callback({ name });
				} finally {
					held.delete(name);
				}
			},
		};
		Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
	}
});

/**
 * The real tracker on a stand-in provider (the same object tells the buffer
 * which updates came from the server). `storedNow` is the server announcing a
 * store of `doc` as it is now.
 */
function connection(ydoc: Y.Doc) {
	const provider = { hasUnsyncedChanges: false, on: () => {}, off: () => {} };
	const tracker = new PersistenceTracker(ydoc, provider);
	const persistence = Object.assign(tracker, {
		storedNow(doc: Y.Doc) {
			tracker.markStored(Y.snapshot(doc));
		},
	});
	return { provider, persistence };
}

async function bufferNames(): Promise<string[]> {
	const dbs = await indexedDB.databases();
	return dbs.map((d) => d.name ?? '').filter((n) => n.startsWith('orimora-buffer:'));
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('LocalBuffer', () => {
	let documentId: string;

	beforeEach(async () => {
		documentId = crypto.randomUUID();
		await deleteAllBuffersOnDevice();
	});

	async function start(
		ydoc: Y.Doc,
		generation = 'g1',
		onConflict: (c: BufferConflict) => void = () => {}
	) {
		const { provider, persistence } = connection(ydoc);
		const buffer = await LocalBuffer.start({
			userId: 'u1',
			documentId,
			generation,
			ydoc,
			provider,
			persistence,
			onConflict,
		});
		return { buffer, provider, persistence };
	}

	it('should keep local updates and skip those from the server', async () => {
		const ydoc = new Y.Doc();
		const { buffer, provider } = await start(ydoc);

		ydoc.transact(() => ydoc.getText('t').insert(0, 'from server'), provider);
		expect(await bufferNames()).toEqual([]);

		ydoc.getText('t').insert(0, 'typed ');
		await wait(20);
		expect(await bufferNames()).toHaveLength(1);
		expect(buffer.holdsUnsentChanges).toBe(true);
		await buffer.discard();
	});

	it('should clear only once the server announced a store covering the buffer', async () => {
		const ydoc = new Y.Doc();
		const { buffer, persistence } = await start(ydoc);
		ydoc.getText('t').insert(0, 'typed');
		await wait(20);
		// Received is not stored: nothing announced yet, the buffer stays.
		await wait(50);
		expect(await bufferNames()).toHaveLength(1);

		persistence.storedNow(ydoc);
		await wait(20);

		expect(await bufferNames()).toEqual([]);
		expect(buffer.holdsUnsentChanges).toBe(false);
		await buffer.dispose();
	});

	it('should keep the buffer when closed before the store, for the next tab to adopt', async () => {
		const first = new Y.Doc();
		const { buffer } = await start(first);
		first.getText('t').insert(0, 'unsent');
		await wait(20);
		await buffer.dispose();
		expect(await bufferNames()).toHaveLength(1);

		const second = new Y.Doc();
		const next = await start(second);
		await wait(20);

		expect(second.getText('t').toString()).toBe('unsent');
		// The orphan is gone; the adopted updates live in the new tab's own buffer.
		expect(await bufferNames()).toHaveLength(1);
		await next.buffer.discard();
	});

	it('should not merge a buffer of another generation and offer it instead', async () => {
		const first = new Y.Doc();
		const { buffer } = await start(first, 'old');
		first.getText('t').insert(0, 'for the old state');
		await wait(20);
		await buffer.dispose();

		const conflicts: BufferConflict[] = [];
		const second = new Y.Doc();
		const next = await start(second, 'new', (c) => conflicts.push(c));

		expect(second.getText('t').toString()).toBe('');
		expect(conflicts.map((c) => c.text)).toEqual(['for the old state']);
		await conflicts[0]!.discard();
		expect(await bufferNames()).toEqual([]);
		await next.buffer.dispose();
	});

	it('should report and delete this tab’s own unsent changes at logout', async () => {
		const ydoc = new Y.Doc();
		await start(ydoc);
		ydoc.getText('t').insert(0, 'typed before logout');
		await wait(20);

		expect(await hasUnsentChangesOnDevice()).toBe(true);
		await deleteAllBuffersOnDevice();

		expect(await bufferNames()).toEqual([]);
		expect(await hasUnsentChangesOnDevice()).toBe(false);
	});

	it('should not report stored changes as unsent at logout', async () => {
		const ydoc = new Y.Doc();
		const { buffer, persistence } = await start(ydoc);
		ydoc.getText('t').insert(0, 'stored already');
		await wait(20);
		persistence.storedNow(ydoc);
		await wait(20);

		expect(await hasUnsentChangesOnDevice()).toBe(false);
		await buffer.dispose();
	});

	it('should delete a document’s unowned buffers when access is denied', async () => {
		const ydoc = new Y.Doc();
		const { buffer } = await start(ydoc);
		ydoc.getText('t').insert(0, 'x');
		await wait(20);
		await buffer.dispose();

		await deleteBuffers('u1', documentId);

		expect(await bufferNames()).toEqual([]);
	});

	it('should keep a keystroke when the tab closes right after it', async () => {
		const ydoc = new Y.Doc();
		const { buffer } = await start(ydoc);

		ydoc.getText('t').insert(0, 'k');
		expect(buffer.holdsUnsentChanges).toBe(true);
		await buffer.dispose();

		expect(await bufferNames()).toHaveLength(1);
	});

	it('should keep a keystroke typed right after the buffer was cleared', async () => {
		const ydoc = new Y.Doc();
		const { buffer, persistence } = await start(ydoc);
		ydoc.getText('t').insert(0, 'stored');
		await wait(20);
		persistence.storedNow(ydoc);
		await wait(20);
		expect(await bufferNames()).toEqual([]);

		ydoc.getText('t').insert(0, 'k');
		await buffer.dispose();

		expect(await bufferNames()).toHaveLength(1);
	});

	it('should keep a change that only deletes until a store contains it', async () => {
		const ydoc = new Y.Doc();
		const { buffer, persistence } = await start(ydoc);
		ydoc.getText('t').insert(0, 'a paragraph');
		await wait(20);
		persistence.storedNow(ydoc);
		await wait(20);
		const storedBefore = Y.snapshot(ydoc);

		ydoc.getText('t').delete(0, 2);
		await wait(20);
		persistence.markStored(storedBefore);
		await wait(20);
		expect(buffer.holdsUnsentChanges).toBe(true);
		expect(await bufferNames()).toHaveLength(1);
		expect(await hasUnsentChangesOnDevice()).toBe(true);

		persistence.storedNow(ydoc);
		await wait(20);
		expect(await bufferNames()).toEqual([]);
		await buffer.dispose();
	});

	it('should stop listening once discarded', async () => {
		const ydoc = new Y.Doc();
		const { buffer } = await start(ydoc);
		await buffer.discard();
		const spy = vi.spyOn(indexedDB, 'open');

		ydoc.getText('t').insert(0, 'after discard');
		await wait(20);

		expect(spy).not.toHaveBeenCalled();
	});
});
