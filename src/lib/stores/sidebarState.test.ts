import { describe, it, expect } from 'vitest';
import { memoryStorage } from '../../tests/helpers/memory-storage';
import {
	MAX_EXPANDED_IDS,
	SIDEBAR_STATE_STORAGE_KEY,
	defaultSidebarState,
	parseSidebarState,
	patchSidebarState,
	readSidebarState,
} from './sidebarState';

describe('parseSidebarState', () => {
	it('should return the defaults when nothing is stored', () => {
		expect(parseSidebarState(null)).toEqual(defaultSidebarState());
	});

	it('should return the defaults for a corrupt value', () => {
		expect(parseSidebarState('{not json')).toEqual(defaultSidebarState());
		expect(parseSidebarState('[1,2]')).toEqual(defaultSidebarState());
		expect(parseSidebarState('null')).toEqual(defaultSidebarState());
	});

	it('should read stored flags and ID lists', () => {
		const stored = JSON.stringify({
			open: false,
			tagsExpanded: false,
			starsExpanded: true,
			pinsExpanded: false,
			expandedCollections: ['c1'],
			expandedDocs: ['d1', 'd2'],
		});

		expect(parseSidebarState(stored)).toEqual({
			open: false,
			tagsExpanded: false,
			starsExpanded: true,
			pinsExpanded: false,
			expandedCollections: ['c1'],
			expandedDocs: ['d1', 'd2'],
		});
	});

	it('should fall back per key when a value has the wrong type', () => {
		const stored = JSON.stringify({ tagsExpanded: 'no', open: false, expandedDocs: 'd1' });

		const state = parseSidebarState(stored);

		expect(state.tagsExpanded).toBe(true);
		expect(state.open).toBe(false);
		expect(state.expandedDocs).toEqual([]);
	});

	it('should drop non-string, empty and duplicate IDs', () => {
		const stored = JSON.stringify({ expandedDocs: ['d1', 7, '', null, 'd1', 'd2'] });

		expect(parseSidebarState(stored).expandedDocs).toEqual(['d1', 'd2']);
	});

	it('should keep only the most recent IDs beyond the bound', () => {
		const ids = Array.from({ length: MAX_EXPANDED_IDS + 5 }, (_, i) => `d${i}`);

		const state = parseSidebarState(JSON.stringify({ expandedDocs: ids }));

		expect(state.expandedDocs).toHaveLength(MAX_EXPANDED_IDS);
		expect(state.expandedDocs[0]).toBe('d5');
		expect(state.expandedDocs.at(-1)).toBe(`d${MAX_EXPANDED_IDS + 4}`);
	});
});

describe('patchSidebarState', () => {
	it('should persist a patch and leave the other keys alone', () => {
		const storage = memoryStorage();
		patchSidebarState(storage, { tagsExpanded: false, expandedDocs: ['d1'] });

		patchSidebarState(storage, { open: false });

		expect(readSidebarState(storage)).toEqual({
			...defaultSidebarState(),
			open: false,
			tagsExpanded: false,
			expandedDocs: ['d1'],
		});
	});

	it('should bound the ID lists it writes', () => {
		const storage = memoryStorage();
		const ids = Array.from({ length: MAX_EXPANDED_IDS + 1 }, (_, i) => `c${i}`);

		patchSidebarState(storage, { expandedCollections: ids });

		const raw = JSON.parse(storage.getItem(SIDEBAR_STATE_STORAGE_KEY) ?? '{}') as {
			expandedCollections: string[];
		};
		expect(raw.expandedCollections).toHaveLength(MAX_EXPANDED_IDS);
	});

	it('should not throw when storage is unavailable', () => {
		const broken = {
			getItem: (): string | null => {
				throw new Error('denied');
			},
			setItem: (): void => {
				throw new Error('denied');
			},
		};

		expect(() => patchSidebarState(broken, { open: false })).not.toThrow();
		expect(readSidebarState(broken)).toEqual(defaultSidebarState());
	});
});
