/**
 * Reactive sidebar layout (Svelte 5 runes): which sections and tree nodes are
 * open. Restores the persisted layout on mount and writes every change back.
 * Parsing and storage live in `./sidebarState`.
 *
 * Construct during component initialisation — it registers `onMount` and an
 * `$effect` on the owning component.
 */
import { onMount } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';
import { patchSidebarState, readSidebarState } from './sidebarState';

interface TreeNode {
	id: string;
	children: TreeNode[];
}

interface TreeCollection {
	id: string;
	documents: TreeNode[];
}

function collectDocIds(nodes: TreeNode[], into: Set<string>): void {
	for (const node of nodes) {
		into.add(node.id);
		collectDocIds(node.children, into);
	}
}

export class SidebarLayout {
	tagsExpanded = $state(true);
	starsExpanded = $state(true);
	pinsExpanded = $state(true);
	readonly expandedCollections = new SvelteSet<string>();
	/** Expanded document nodes — shared with the tree node components. */
	readonly expandedDocs = new SvelteSet<string>();
	/** False until the stored layout was applied, so defaults never overwrite it. */
	#hydrated = $state(false);

	/** @param getCollections the current tree; stored IDs missing from it are dropped. */
	constructor(getCollections: () => TreeCollection[]) {
		onMount(() => {
			this.#hydrate(getCollections());
			this.#hydrated = true;
		});

		$effect(() => {
			if (!this.#hydrated) return;
			patchSidebarState(localStorage, {
				tagsExpanded: this.tagsExpanded,
				starsExpanded: this.starsExpanded,
				pinsExpanded: this.pinsExpanded,
				expandedCollections: [...this.expandedCollections],
				expandedDocs: [...this.expandedDocs],
			});
		});
	}

	#hydrate(collections: TreeCollection[]): void {
		const stored = readSidebarState(localStorage);
		this.tagsExpanded = stored.tagsExpanded;
		this.starsExpanded = stored.starsExpanded;
		this.pinsExpanded = stored.pinsExpanded;

		const collectionIds = new Set(collections.map((c) => c.id));
		const docIds = new Set<string>();
		for (const collection of collections) collectDocIds(collection.documents, docIds);

		for (const id of stored.expandedCollections) {
			if (collectionIds.has(id)) this.expandedCollections.add(id);
		}
		for (const id of stored.expandedDocs) {
			if (docIds.has(id)) this.expandedDocs.add(id);
		}
	}
}
