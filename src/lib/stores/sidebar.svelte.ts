/**
 * Sidebar state: which collections/documents are expanded.
 * Uses Svelte 5 Runes (module-level $state).
 */

type SidebarState = {
	expandedCollections: Set<string>;
	expandedDocuments: Set<string>;
};

const state = $state<SidebarState>({
	expandedCollections: new Set(),
	expandedDocuments: new Set(),
});

export function toggleCollection(id: string) {
	if (state.expandedCollections.has(id)) {
		state.expandedCollections.delete(id);
	} else {
		state.expandedCollections.add(id);
	}
}

export function toggleDocument(id: string) {
	if (state.expandedDocuments.has(id)) {
		state.expandedDocuments.delete(id);
	} else {
		state.expandedDocuments.add(id);
	}
}

export function isCollectionExpanded(id: string) {
	return state.expandedCollections.has(id);
}

export function isDocumentExpanded(id: string) {
	return state.expandedDocuments.has(id);
}

export const sidebar = state;
