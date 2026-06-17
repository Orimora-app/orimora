import { describe, it, expect } from 'vitest';
import { buildAllTagsPredicate, mergeTagFilters } from './tag-filter';

describe('mergeTagFilters', () => {
	it('returns an empty list when nothing is passed', () => {
		expect(mergeTagFilters()).toEqual([]);
		expect(mergeTagFilters(undefined, [])).toEqual([]);
	});

	it('merges the singular tag and the plural list', () => {
		expect(mergeTagFilters('alpha', ['beta'])).toEqual(['beta', 'alpha']);
	});

	it('lowercases and trims every value', () => {
		expect(mergeTagFilters('  Alpha  ', ['BETA', ' Gamma'])).toEqual([
			'beta',
			'gamma',
			'alpha',
		]);
	});

	it('dedupes case-insensitively across both inputs', () => {
		expect(mergeTagFilters('Alpha', ['alpha', 'ALPHA', 'beta'])).toEqual(['alpha', 'beta']);
	});

	it('drops blank and whitespace-only entries', () => {
		expect(mergeTagFilters('', ['  ', 'alpha', ''])).toEqual(['alpha']);
	});
});

describe('buildAllTagsPredicate', () => {
	it('returns null for an empty / blank tag set (so callers can skip it)', () => {
		expect(buildAllTagsPredicate('team-1', [])).toBeNull();
		expect(buildAllTagsPredicate('team-1', ['  ', ''])).toBeNull();
	});

	it('returns a SQL predicate when at least one real tag is present', () => {
		const pred = buildAllTagsPredicate('team-1', ['alpha']);
		expect(pred).not.toBeNull();
	});

	it('produces one EXISTS clause per distinct tag (AND-joined)', () => {
		// Two distinct tags → the rendered SQL carries two correlated EXISTS
		// sub-selects joined by AND. We assert on the chunk count growing with the
		// tag count rather than the exact SQL string (kept resilient to wording).
		const one = buildAllTagsPredicate('team-1', ['alpha']);
		const two = buildAllTagsPredicate('team-1', ['alpha', 'beta']);
		expect(one).not.toBeNull();
		expect(two).not.toBeNull();
		// drizzle SQL carries its parts in `queryChunks`; more tags → more chunks.
		const oneChunks = (one as unknown as { queryChunks: unknown[] }).queryChunks.length;
		const twoChunks = (two as unknown as { queryChunks: unknown[] }).queryChunks.length;
		expect(twoChunks).toBeGreaterThan(oneChunks);
	});
});
