import { describe, it, expect } from 'vitest';
import { BufferRegistry, bufferName, type BufferEntry } from './registry';
import { memoryStorage } from '../../../../tests/helpers/memory-storage';

const entry = (over: Partial<BufferEntry> = {}): BufferEntry => ({
	name: bufferName({ userId: 'u1', documentId: 'd1', generation: 'g1', tabId: 't1' }),
	userId: 'u1',
	documentId: 'd1',
	generation: 'g1',
	touchedAt: 1,
	...over,
});

describe('bufferName', () => {
	it('should carry user, document, generation and tab', () => {
		expect(bufferName({ userId: 'u', documentId: 'd', generation: 'g', tabId: 't' })).toBe(
			'orimora-buffer:u:d:g:t'
		);
	});
});

describe('BufferRegistry', () => {
	it('should keep one entry per buffer and update its time', () => {
		const index = new BufferRegistry(memoryStorage());

		index.touch(entry());
		index.touch(entry({ touchedAt: 2 }));

		expect(index.list()).toEqual([entry({ touchedAt: 2 })]);
	});

	it('should select by user and by document', () => {
		const index = new BufferRegistry(memoryStorage());
		index.touch(entry());
		index.touch(entry({ name: 'orimora-buffer:u1:d2:g:t', documentId: 'd2' }));
		index.touch(entry({ name: 'orimora-buffer:u2:d1:g:t', userId: 'u2' }));

		expect(index.forUser('u1')).toHaveLength(2);
		expect(index.forDocument('u1', 'd2').map((e) => e.documentId)).toEqual(['d2']);
	});

	it('should drop a removed entry', () => {
		const index = new BufferRegistry(memoryStorage());
		index.touch(entry());

		index.remove(entry().name);

		expect(index.list()).toEqual([]);
	});

	it('should ignore garbage and foreign entries in storage', () => {
		const storage = memoryStorage();
		storage.setItem('orimora:local-buffer:' + entry().name, JSON.stringify(entry()));
		storage.setItem('orimora:local-buffer:other-db', JSON.stringify({ name: 'other-db' }));
		storage.setItem('orimora:local-buffer:broken', '{not json');
		// An entry filed under another buffer's key is not trusted either.
		storage.setItem('orimora:local-buffer:orimora-buffer:x', JSON.stringify(entry()));
		storage.setItem('unrelated', JSON.stringify(entry()));

		expect(new BufferRegistry(storage).list()).toEqual([entry()]);
	});

	it('should not lose an entry when two tabs write at the same time', () => {
		const storage = memoryStorage();
		const tabA = new BufferRegistry(storage);
		const tabB = new BufferRegistry(storage);
		const a = entry({ name: 'orimora-buffer:u1:d1:g1:a' });
		const b = entry({ name: 'orimora-buffer:u1:d2:g1:b', documentId: 'd2' });

		// Both read the index, then both write: a shared list would keep only one.
		tabA.list();
		tabB.list();
		tabA.touch(a);
		tabB.touch(b);

		expect(
			new BufferRegistry(storage)
				.list()
				.map((e) => e.name)
				.sort()
		).toEqual([a.name, b.name].sort());
	});

	it('should work without storage', () => {
		const index = new BufferRegistry(null);

		index.touch(entry());

		expect(index.list()).toEqual([]);
	});

	it('should survive storage that throws', () => {
		const blocked = () => {
			throw new Error('blocked');
		};
		const index = new BufferRegistry({
			getItem: blocked,
			setItem: blocked,
			removeItem: blocked,
			key: blocked,
			get length(): number {
				return blocked();
			},
		});

		expect(() => index.touch(entry())).not.toThrow();
		expect(() => index.remove(entry().name)).not.toThrow();
		expect(index.list()).toEqual([]);
	});
});
