/**
 * Sidebar drag-and-drop helpers built on Pragmatic Drag and Drop.
 *
 * Why this exists: we previously stacked `@thisux/sveltednd` for documents on
 * top of native HTML5 collection-drag. The two systems fought over `dataTransfer`
 * and the library's container-based segregation made cross-hierarchy moves
 * impossible. This module replaces both with a single, framework-agnostic
 * source of truth (Atlassian's pragmatic-drag-and-drop, the same engine that
 * powers Trello/Jira/Confluence).
 *
 * Architecture:
 *   - Each DocTreeNode binds itself as both a `draggable` (drag source) and a
 *     `dropTargetForElements` (drop zone) via $effects.
 *   - Drop targets attach a tree-hitbox `Instruction` to their data, which
 *     exposes the four interaction modes we need: reorder-above, reorder-below,
 *     make-child (= "into"), reparent (= "out one level").
 *   - A single `monitorForElements` in Sidebar.svelte observes every drop and
 *     routes it to the correct backend API (documents.reorder / documents.move).
 *
 * The reactive `dndTreeState` below mirrors what each individual node needs to
 * know about an active drag without each node having to register its own
 * monitor — important because we may render hundreds of nodes.
 */

import {
	dropTargetForElements,
	monitorForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import type { Action } from 'svelte/action';

/** Marker stamped onto every doc-drag payload so monitors can reject foreign drags (e.g. file-drop from desktop). */
export const DOC_DRAG_KIND = 'orimora.doc' as const;

/**
 * Payload carried with every doc drag. Kept intentionally small — the rest
 * (collection, parent) is looked up from in-memory tree state at drop time
 * because it would otherwise go stale during a long drag.
 *
 * The index signature is required by `pragmatic-drag-and-drop`'s
 * `getInitialData` typing (`Record<string, unknown>`).
 */
export interface DocDragData {
	kind: typeof DOC_DRAG_KIND;
	id: string;
	/** Used by drop targets to suppress "make-child" / "reparent" of self into own subtree. */
	ancestorIds: string[];
	[key: string]: unknown;
}

/** Type guard — the only entry-point for trusting drag data from the library. */
export function isDocDragData(data: unknown): data is DocDragData {
	if (!data || typeof data !== 'object') return false;
	const d = data as Record<string, unknown>;
	return (
		d.kind === DOC_DRAG_KIND &&
		typeof d.id === 'string' &&
		Array.isArray(d.ancestorIds) &&
		d.ancestorIds.every((x) => typeof x === 'string')
	);
}

/**
 * Reactive global drag state. Components read this with `$derived` to render
 * drag-affordances (handles, hover tints) without subscribing their own
 * monitors. A single shared monitor is set up lazily on first read.
 *
 * Using a `$state`-bound class instance because module-level `$state` exports
 * are explicitly disallowed in Svelte 5 — only via classes (or runed
 * functions) can shared reactive state cross module boundaries.
 */
class DndTreeState {
	#isDragging = $state(false);
	#draggedDocId = $state<string | null>(null);
	#cleanup: (() => void) | null = null;
	#refCount = 0;

	get isDragging(): boolean {
		return this.#isDragging;
	}

	get draggedDocId(): string | null {
		return this.#draggedDocId;
	}

	/**
	 * Components call this once on mount and dispose on unmount. The monitor
	 * is lifetime-managed via reference counting so there's exactly one active
	 * regardless of how many components consume the state.
	 */
	subscribe(): () => void {
		this.#refCount += 1;
		if (this.#refCount === 1) this.#start();
		return () => {
			this.#refCount -= 1;
			if (this.#refCount === 0) this.#stop();
		};
	}

	#start(): void {
		this.#cleanup = monitorForElements({
			canMonitor: ({ source }) => isDocDragData(source.data),
			onDragStart: ({ source }) => {
				if (!isDocDragData(source.data)) return;
				this.#isDragging = true;
				this.#draggedDocId = source.data.id;
			},
			onDrop: () => {
				this.#isDragging = false;
				this.#draggedDocId = null;
			},
		});
	}

	#stop(): void {
		this.#cleanup?.();
		this.#cleanup = null;
		this.#isDragging = false;
		this.#draggedDocId = null;
	}
}

export const dndTreeState = new DndTreeState();

/**
 * Svelte action that registers an element as a Pragmatic-DnD drop target for
 * docs being moved across collections. Uses Svelte's action lifecycle so it
 * automatically cleans up when the element leaves the DOM (e.g. collection
 * removed) — much cleaner than running a parent `$effect` with DOM queries.
 *
 * Args are passed by reference and updated via `update()`, which is invoked
 * whenever the bound expression changes.
 */
export interface CollectionDropTargetArgs {
	collectionId: string;
	onEnter: (collectionId: string) => void;
	onLeave: (collectionId: string) => void;
}

export const collectionDropTarget: Action<HTMLElement, CollectionDropTargetArgs> = (
	node,
	initial
) => {
	let current = initial;
	const cleanup = dropTargetForElements({
		element: node,
		canDrop: ({ source }) => isDocDragData(source.data),
		// `current` is captured by reference so updates to collectionId between
		// renders are reflected without re-binding the drop target.
		getData: () => ({
			kind: 'orimora.collection-target',
			collectionId: current.collectionId,
		}),
		onDragEnter: () => current.onEnter(current.collectionId),
		onDragLeave: () => current.onLeave(current.collectionId),
		onDrop: () => current.onLeave(current.collectionId),
	});
	return {
		update(next) {
			current = next;
		},
		destroy: cleanup,
	};
};
