import { describe, it, expect } from 'vitest';
import { buildPaletteNav, type PaletteNavItem } from './command-palette-nav';

const items: PaletteNavItem[] = [
	{ id: 'home', label: 'Go to home', icon: 'home', href: '/home' },
	{ id: 'search', label: 'Open search', icon: 'search', href: '/search' },
	{ id: 'settings', label: 'Settings', icon: 'settings', href: '/settings/profile' },
];
const searchAllLabel = (q: string) => `Search all documents for "${q}"`;
const newDocument = { label: 'New document', collectionId: 'col-1' };

describe('buildPaletteNav', () => {
	it('lists every destination when nothing is typed', () => {
		const nav = buildPaletteNav({ query: '  ', items, newDocument, searchAllLabel });

		expect(nav.map((n) => n.id)).toEqual(['new-doc', 'home', 'search', 'settings']);
		expect(nav[2]?.href).toBe('/search');
	});

	it('leads with the full-search row so Enter on typed text always searches', () => {
		const nav = buildPaletteNav({ query: 'sett', items, newDocument, searchAllLabel });

		expect(nav.map((n) => n.id)).toEqual(['search', 'settings']);
	});

	it('never puts an action first for a word that happens to match its label', () => {
		for (const query of ['new', 'doc', 'home']) {
			const nav = buildPaletteNav({ query, items, newDocument, searchAllLabel });

			expect(nav[0]?.id).toBe('search');
			expect(nav[0]?.href).toBe(`/search?q=${query}`);
		}
	});

	it('offers the full result page as the only row for a pure search term', () => {
		const nav = buildPaletteNav({ query: ' Q3 & plan ', items, newDocument, searchAllLabel });

		expect(nav).toHaveLength(1);
		expect(nav[0]?.label).toBe('Search all documents for "Q3 & plan"');
		expect(nav[0]?.href).toBe('/search?q=Q3%20%26%20plan');
	});

	it('does not list the plain search destination twice when its label matches', () => {
		const nav = buildPaletteNav({ query: 'search', items, newDocument: null, searchAllLabel });

		expect(nav.filter((n) => n.id === 'search')).toHaveLength(1);
		expect(nav[0]?.href).toBe('/search?q=search');
	});

	it('keeps the new-document row only while it matches and creation is allowed', () => {
		const typed = buildPaletteNav({ query: 'new', items, newDocument, searchAllLabel });
		const denied = buildPaletteNav({ query: '', items, newDocument: null, searchAllLabel });

		expect(typed[1]).toMatchObject({ id: 'new-doc', newDocumentCollectionId: 'col-1' });
		expect(denied.some((n) => n.id === 'new-doc')).toBe(false);
	});
});
