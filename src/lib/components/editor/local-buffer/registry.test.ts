import { describe, it, expect } from 'vitest';
import { BufferRegistry, bufferName, type BufferEntry } from './registry';

function memoryStorage() {
	const data = new Map<string, string>();
	return {
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
	};
}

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
		storage.setItem(
			'orimora:local-buffers',
			JSON.stringify([entry(), { name: 'other-db', userId: 'x' }, 42])
		);

		expect(new BufferRegistry(storage).list()).toEqual([entry()]);
	});

	it('should work without storage', () => {
		const index = new BufferRegistry(null);

		index.touch(entry());

		expect(index.list()).toEqual([]);
	});

	it('should survive storage that throws', () => {
		const index = new BufferRegistry({
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			},
		});

		expect(() => index.touch(entry())).not.toThrow();
		expect(index.list()).toEqual([]);
	});
});
