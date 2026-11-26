import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { PersistenceTracker, covers, decodeStoredVector, reachOf } from './collab-persistence';

function fakeProvider() {
	const listeners = new Set<() => void>();
	return {
		hasUnsyncedChanges: false,
		on: (_e: 'unsyncedChanges', fn: () => void) => void listeners.add(fn),
		off: (_e: 'unsyncedChanges', fn: () => void) => void listeners.delete(fn),
	};
}

const vectorOf = (doc: Y.Doc) => Y.decodeStateVector(Y.encodeStateVector(doc));

describe('covers', () => {
	it('should require every client clock to be reached', () => {
		expect(covers(new Map([[1, 5]]), new Map([[1, 5]]))).toBe(true);
		expect(covers(new Map([[1, 4]]), new Map([[1, 5]]))).toBe(false);
		expect(covers(new Map([[1, 5]]), new Map([[2, 1]]))).toBe(false);
		expect(covers(new Map(), new Map())).toBe(true);
	});
});

describe('reachOf', () => {
	it('should give the end clock of every update, not only a client’s first', () => {
		const doc = new Y.Doc();
		const updates: Uint8Array[] = [];
		doc.on('update', (u: Uint8Array) => updates.push(u));
		doc.getText('t').insert(0, 'abc');
		doc.getText('t').insert(3, 'de');

		expect(reachOf(updates[0]!)).toEqual(new Map([[doc.clientID, 3]]));
		expect(reachOf(updates[1]!)).toEqual(new Map([[doc.clientID, 5]]));
	});

	it('should give nothing for an update that only deletes', () => {
		const doc = new Y.Doc();
		doc.getText('t').insert(0, 'abc');
		const updates: Uint8Array[] = [];
		doc.on('update', (u: Uint8Array) => updates.push(u));
		doc.getText('t').delete(0, 1);

		expect(reachOf(updates[0]!).size).toBe(0);
	});
});

describe('decodeStoredVector', () => {
	it('should read the base64 the server sends', () => {
		const doc = new Y.Doc();
		doc.getText('t').insert(0, 'abc');
		const base64 = Buffer.from(Y.encodeStateVector(doc)).toString('base64');

		expect(decodeStoredVector(base64)).toEqual(vectorOf(doc));
	});
});

describe('PersistenceTracker', () => {
	it('should not be saving before anything was typed', () => {
		const tracker = new PersistenceTracker(new Y.Doc(), fakeProvider());

		expect(tracker.saving).toBe(false);
	});

	it('should be saving until the server announces a store that covers the typing', () => {
		const doc = new Y.Doc();
		const tracker = new PersistenceTracker(doc, fakeProvider());
		doc.getText('t').insert(0, 'typed');
		expect(tracker.saving).toBe(true);

		tracker.markStored(new Map([[doc.clientID, 2]]));
		expect(tracker.saving).toBe(true);

		tracker.markStored(vectorOf(doc));
		expect(tracker.saving).toBe(false);
	});

	it('should stay saving while the server has not even received the change', () => {
		const doc = new Y.Doc();
		const provider = { ...fakeProvider(), hasUnsyncedChanges: true };
		const tracker = new PersistenceTracker(doc, provider);

		expect(tracker.saving).toBe(true);
	});

	it('should never move a stored clock backwards', () => {
		const tracker = new PersistenceTracker(new Y.Doc(), fakeProvider());
		tracker.markStored(new Map([[7, 10]]));
		tracker.markStored(new Map([[7, 3]]));

		expect(tracker.isStored(new Map([[7, 10]]))).toBe(true);
	});

	it('should notify on stores and local changes, and stop after destroy', () => {
		const doc = new Y.Doc();
		const tracker = new PersistenceTracker(doc, fakeProvider());
		let calls = 0;
		tracker.on(() => (calls += 1));

		doc.getText('t').insert(0, 'x');
		tracker.markStored(vectorOf(doc));
		expect(calls).toBe(2);

		tracker.destroy();
		doc.getText('t').insert(0, 'y');
		expect(calls).toBe(2);
	});
});
