import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as Y from 'yjs';
import { memoryStorage } from '../../../tests/helpers/memory-storage';

/** Stand-in for the Hocuspocus provider: the server side is played by the test. */
const providers = vi.hoisted(() => [] as Array<FakeProvider>);

interface FakeProvider {
	hasUnsyncedChanges: boolean;
	awareness: { setLocalStateField: () => void; on: () => void; off: () => void };
	on(event: string, fn: (data?: unknown) => void): void;
	off(event: string, fn: (data?: unknown) => void): void;
	emit(event: string, data?: unknown): void;
	disconnect: ReturnType<typeof vi.fn>;
	destroy: () => void;
}

vi.mock('@hocuspocus/provider', () => ({
	HocuspocusProvider: class {
		hasUnsyncedChanges = false;
		awareness = { setLocalStateField: () => {}, on: () => {}, off: () => {} };
		disconnect = vi.fn();
		#listeners = new Map<string, Set<(data?: unknown) => void>>();
		constructor() {
			providers.push(this as unknown as FakeProvider);
		}
		on(event: string, fn: (data?: unknown) => void) {
			const set = this.#listeners.get(event) ?? new Set();
			set.add(fn);
			this.#listeners.set(event, set);
		}
		off(event: string, fn: (data?: unknown) => void) {
			this.#listeners.get(event)?.delete(fn);
		}
		emit(event: string, data?: unknown) {
			for (const fn of this.#listeners.get(event) ?? []) fn(data);
		}
		destroy() {}
	},
}));

// XP toasts are UI; their store needs the Svelte compiler.
vi.mock('#lib/utils/api.ts', () => ({ showGamificationToasts: () => {} }));

import { CollabAccessDeniedError, createCollaborationConnection } from './collaboration-provider';

beforeAll(() => {
	(globalThis as Record<string, unknown>).window = { localStorage: memoryStorage() };
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bufferNames(): Promise<string[]> {
	return (await indexedDB.databases())
		.map((d) => d.name ?? '')
		.filter((n) => n.startsWith('orimora-buffer:'));
}

describe('createCollaborationConnection', () => {
	it('should drop the local copies and stop retrying when access is revoked after the sync', async () => {
		const conn = await createCollaborationConnection({
			documentId: crypto.randomUUID(),
			collabUrl: 'ws://collab.test',
			user: { name: 'U', color: '#000' },
			userId: 'u1',
		});
		const provider = providers.at(-1)!;
		provider.emit('synced');
		await conn.whenSynced;
		const empty = Buffer.from(Y.encodeSnapshot(Y.emptySnapshot)).toString('base64');
		provider.emit('stateless', {
			payload: JSON.stringify({
				type: 'orimora:generation',
				generation: 'g1',
				snapshot: empty,
			}),
		});
		expect(await conn.startLocalBuffer(() => {})).toBe(true);
		(conn.ydoc as unknown as Y.Doc).getText('t').insert(0, 'typed before the revoke');
		await wait(20);
		expect(await bufferNames()).toHaveLength(1);

		// The server refuses the reconnect: access was revoked meanwhile.
		provider.emit('authenticationFailed', { reason: 'no access' });
		const denied = await conn.deniedAfterSync;
		await wait(20);

		expect(denied).toBeInstanceOf(CollabAccessDeniedError);
		expect(provider.disconnect).toHaveBeenCalled();
		expect(await bufferNames()).toEqual([]);
		conn.destroy();
	});
});
