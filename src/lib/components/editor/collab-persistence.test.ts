import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { PersistenceTracker, decodeStoredSnapshot } from './collab-persistence';

function fakeProvider() {
	const listeners = new Set<() => void>();
	return {
		hasUnsyncedChanges: false,
		on: (_e: 'unsyncedChanges', fn: () => void) => void listeners.add(fn),
		off: (_e: 'unsyncedChanges', fn: () => void) => void listeners.delete(fn),
	};
}

/**
 * An editor and the server's copy of its document. The server document
 * collects garbage like Hocuspocus does; `store()` is what the server
 * announces after a store (`snapshotYDoc` → `orimora:stored`).
 */
function editorAndServer() {
	const provider = fakeProvider();
	const editor = new Y.Doc();
	const server = new Y.Doc({ gc: true });
	editor.on('update', (u: Uint8Array, origin: unknown) => {
		if (origin !== provider) Y.applyUpdate(server, u);
	});
	const tracker = new PersistenceTracker(editor, provider);
	const store = () => {
		const base64 = Buffer.from(Y.encodeSnapshot(Y.snapshot(server))).toString('base64');
		tracker.markStored(decodeStoredSnapshot(base64));
	};
	return { editor, server, provider, tracker, store };
}

describe('PersistenceTracker', () => {
	it('should not be saving before anything was typed', () => {
		const tracker = new PersistenceTracker(new Y.Doc(), fakeProvider());

		expect(tracker.saving).toBe(false);
		expect(tracker.hasUnstoredChanges).toBe(false);
	});

	it('should be saving until the server announces a store that contains the typing', () => {
		const { editor, tracker, store } = editorAndServer();
		editor.getText('t').insert(0, 'typed');
		expect(tracker.saving).toBe(true);

		store();

		expect(tracker.saving).toBe(false);
	});

	it('should not count a store from before the change', () => {
		const { editor, tracker, store } = editorAndServer();
		editor.getText('t').insert(0, 'first');
		store();
		editor.getText('t').insert(5, ' second');

		expect(tracker.hasUnstoredChanges).toBe(true);
	});

	it('should keep a change that only deletes until a store contains the deletion', () => {
		const { editor, tracker, store } = editorAndServer();
		editor.getText('t').insert(0, 'a paragraph');
		store();

		editor.getText('t').delete(0, 2);
		// The server has received it, but the last store came before it.
		expect(tracker.hasUnstoredChanges).toBe(true);
		expect(tracker.saving).toBe(true);

		store();
		expect(tracker.hasUnstoredChanges).toBe(false);
	});

	it('should stay saving while the server has not even received the change', () => {
		const provider = { ...fakeProvider(), hasUnsyncedChanges: true };
		const tracker = new PersistenceTracker(new Y.Doc(), provider);

		expect(tracker.saving).toBe(true);
	});

	it('should not count updates from the server as its own', () => {
		const { editor, provider, tracker } = editorAndServer();
		const other = new Y.Doc();
		other.getText('t').insert(0, 'from someone else');

		Y.applyUpdate(editor, Y.encodeStateAsUpdate(other), provider);

		expect(tracker.hasUnstoredChanges).toBe(false);
	});

	it('should keep what was stored when an older store is announced late', () => {
		const { editor, server, tracker, store } = editorAndServer();
		editor.getText('t').insert(0, 'abc');
		const older = Y.snapshot(server);
		editor.getText('t').delete(0, 1);
		store();

		tracker.markStored(older);

		expect(tracker.hasUnstoredChanges).toBe(false);
	});

	it('should handle many offline changes, merged, until one store contains them all', () => {
		const { editor, tracker, store } = editorAndServer();
		for (let i = 0; i < 200; i++) editor.getText('t').insert(i, 'x');
		editor.getText('t').delete(0, 50);
		expect(tracker.hasUnstoredChanges).toBe(true);

		store();

		expect(tracker.hasUnstoredChanges).toBe(false);
	});

	it('should notify on stores and local changes, and stop after destroy', () => {
		const { editor, tracker, store } = editorAndServer();
		let calls = 0;
		tracker.on(() => (calls += 1));

		editor.getText('t').insert(0, 'x');
		store();
		expect(calls).toBe(2);

		tracker.destroy();
		editor.getText('t').insert(0, 'y');
		expect(calls).toBe(2);
	});
});
