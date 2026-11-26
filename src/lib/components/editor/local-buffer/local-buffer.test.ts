import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import * as Y from 'yjs';
import {
	LocalBuffer,
	deleteAllBuffersOnDevice,
	deleteBuffers,
	deleteExpiredBuffers,
	hasUnsentChangesOnDevice,
	type BufferConflict,
} from './local-buffer';
import { BUFFER_TTL_MS } from './registry';
import { PersistenceTracker } from '../collab-persistence';
import { memoryStorage } from '../../../../tests/helpers/memory-storage';

/** In-memory `localStorage` and, where Node lacks them, Web Locks. */
beforeAll(() => {
	(globalThis as Record<string, unknown>).window = Object.assign(new EventTarget(), {
		localStorage: memoryStorage(),
	});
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
		onConflict: (c: BufferConflict) => void = () => {},
		userId = 'u1'
	) {
		const { provider, persistence } = connection(ydoc);
		const buffer = await LocalBuffer.start({
			userId,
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

	it('should delete buffers of any user once expired, but not those an open tab holds', async () => {
		const mine = new Y.Doc();
		const left = await start(mine);
		mine.getText('t').insert(0, 'left behind');
		await wait(20);
		await left.buffer.dispose();
		const theirs = new Y.Doc();
		const other = await start(theirs, 'g1', () => {}, 'u2');
		theirs.getText('t').insert(0, 'another account');
		await wait(20);
		await other.buffer.dispose();
		// Another document: on the same one this tab would adopt the first buffer.
		documentId = crypto.randomUUID();
		const open = new Y.Doc();
		const running = await start(open);
		open.getText('t').insert(0, 'still open');
		await wait(20);
		expect(await bufferNames()).toHaveLength(3);

		await deleteExpiredBuffers(Date.now());
		expect(await bufferNames()).toHaveLength(3);

		await deleteExpiredBuffers(Date.now() + BUFFER_TTL_MS + 1);
		const remaining = await bufferNames();
		expect(remaining).toHaveLength(1);
		expect(remaining[0]).toContain(':u1:');
		await running.buffer.discard();
	});

	it('should keep and offer a buffer that builds on changes the server does not have', async () => {
		const server = new Y.Doc();
		server.getText('t').insert(0, 'base ');
		const first = new Y.Doc();
		const { buffer, provider } = await start(first);
		Y.applyUpdate(first, Y.encodeStateAsUpdate(server), provider);
		first.getText('t').insert(5, 'typed on top');
		await wait(20);
		await buffer.dispose();

		// Restored to a state without "base", same generation.
		const conflicts: BufferConflict[] = [];
		const second = new Y.Doc();
		const next = await start(second, 'g1', (c) => conflicts.push(c));

		expect(second.getText('t').toString()).toBe('');
		expect(conflicts.map((c) => c.text)).toEqual(['typed on top']);
		expect((await bufferNames()).length).toBeGreaterThanOrEqual(1);
		await conflicts[0]!.discard();
		await next.buffer.discard();
		expect(await bufferNames()).toEqual([]);
	});

	it('should ask before the tab closes while typed updates are not on disk', async () => {
		const ydoc = new Y.Doc();
		const { buffer } = await start(ydoc);
		const closing = () => {
			const event = new Event('beforeunload', { cancelable: true });
			window.dispatchEvent(event);
			return event.defaultPrevented;
		};

		for (const char of 'typed fast') ydoc.getText('t').insert(0, char);
		expect(closing()).toBe(true);

		await wait(30);
		expect(closing()).toBe(false);
		await buffer.discard();
		expect(closing()).toBe(false);
	});

	it('should write a burst of typing in full', async () => {
		const ydoc = new Y.Doc();
		const { buffer } = await start(ydoc);
		for (let i = 0; i < 50; i++) ydoc.getText('t').insert(i, 'x');
		await buffer.dispose();

		const next = new Y.Doc();
		const adopted = await start(next);

		expect(next.getText('t').toString()).toBe('x'.repeat(50));
		await adopted.buffer.discard();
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
