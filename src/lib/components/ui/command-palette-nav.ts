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
 * Without a query: every destination. With a query: first one row that opens
 * the full result page for the typed text, then the destinations and actions
 * whose label matches.
 *
 * The search row leads on purpose. The palette is the only search surface, so
 * typing a word and pressing Enter must search for it. Ordinary words match
 * action labels ("new" hits "New document", "archiv" hits "Archive"), and an
 * Enter that silently created a document or navigated away would be wrong far
 * more often than right. Destinations stay one arrow key away.
 */
export function buildPaletteNav(input: PaletteNavInput): PaletteNavItem[] {
	const text = input.query.trim();
	const q = text.toLowerCase();
	const newDocument: PaletteNavItem[] =
		input.newDocument && (!q || input.newDocument.label.toLowerCase().includes(q))
			? [
					{
						id: 'new-doc',
						label: input.newDocument.label,
						icon: 'sparkles',
						href: '/home',
						newDocumentCollectionId: input.newDocument.collectionId,
					},
				]
			: [];
	if (!q) return [...newDocument, ...input.items];
	const searchAll: PaletteNavItem = {
		id: 'search',
		label: input.searchAllLabel(text),
		icon: 'search',
		href: `/search?q=${encodeURIComponent(text)}`,
	};
	const rest = input.items.filter((n) => n.id !== 'search' && n.label.toLowerCase().includes(q));
	return [searchAll, ...newDocument, ...rest];
}
