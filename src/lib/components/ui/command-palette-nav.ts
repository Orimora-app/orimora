/**
 * Navigation rows of the command palette, as a pure function so the ordering
 * rules are testable without mounting the component.
 */
export interface PaletteNavItem {
	id: string;
	label: string;
	icon: 'home' | 'search' | 'settings' | 'archive' | 'trash' | 'trophy' | 'sparkles';
	href: string;
	/** When set, choosing this row creates a document instead of navigating. */
	newDocumentCollectionId?: string;
}

export interface PaletteNavInput {
	query: string;
	/** Static destinations; the one with id `search` opens the search page. */
	items: PaletteNavItem[];
	/** "New document" row, or null when the user cannot create one here. */
	newDocument: { label: string; collectionId: string } | null;
	/** Label for the "search all documents for …" row, given the trimmed query. */
	searchAllLabel: (query: string) => string;
}

/**
 * Without a query: every destination. With a query: the destinations whose
 * label matches, then one row that opens the full result page for the typed
 * text. That row replaces the plain "open search" entry and comes last, so
 * typing "sett" + Enter still opens Settings while a pure search term + Enter
 * lands on the result page (filters by tag, collection and status live there).
 */
export function buildPaletteNav(input: PaletteNavInput): PaletteNavItem[] {
	const text = input.query.trim();
	const q = text.toLowerCase();
	const prefix: PaletteNavItem[] = [];
	if (input.newDocument && (!q || input.newDocument.label.toLowerCase().includes(q))) {
		prefix.push({
			id: 'new-doc',
			label: input.newDocument.label,
			icon: 'sparkles',
			href: '/home',
			newDocumentCollectionId: input.newDocument.collectionId,
		});
	}
	if (!q) return [...prefix, ...input.items];
	const rest = input.items.filter((n) => n.id !== 'search' && n.label.toLowerCase().includes(q));
	const searchAll: PaletteNavItem = {
		id: 'search',
		label: input.searchAllLabel(text),
		icon: 'search',
		href: `/search?q=${encodeURIComponent(text)}`,
	};
	return [...prefix, ...rest, searchAll];
}
