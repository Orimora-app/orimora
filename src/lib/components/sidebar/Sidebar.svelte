<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { canClient } from '#lib/utils/can.ts';
	import { untrack } from 'svelte';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import { SidebarLayout } from '#lib/stores/sidebarState.svelte.ts';
	import * as m from '#lib/paraglide/messages.js';
	import SidebarPinnedSection from './SidebarPinnedSection.svelte';
	import SidebarStarredSection from './SidebarStarredSection.svelte';
	import SidebarTagsSection from './SidebarTagsSection.svelte';
	import SidebarNewCollectionForm from './SidebarNewCollectionForm.svelte';
	import CollectionContextMenu from './CollectionContextMenu.svelte';
	import CollectionDropdownMenu from './CollectionDropdownMenu.svelte';
	import CollectionAccessModal from './CollectionAccessModal.svelte';
	import CollectionRenameModal from './CollectionRenameModal.svelte';
	import FolderShareModal from './FolderShareModal.svelte';
	import SendToModal from './SendToModal.svelte';
	import DocTreeNode from './DocTreeNode.svelte';
	import NewDocumentMenu from './NewDocumentMenu.svelte';
	import type { CollectionItem, DocumentItem, PinItem, StarItem, TagItem } from './sidebar-types';
	import { monitorForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
	import {
		extractInstruction,
		type Instruction,
	} from '@atlaskit/pragmatic-drag-and-drop-hitbox/tree-item';
	import { autoScrollForElements } from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element';
	import { isDocDragData, dndTreeState, collectionDropTarget } from './dnd-tree.svelte';
	import { applyOptimisticDrop, cloneCollections, insertRelativeTo } from './sidebar-tree';
	import {
		archiveDocument,
		trashDocument,
		duplicateDocument,
		archiveCollection,
		deleteCollection,
		importZipToCollection,
		reorderCollections,
		setCollectionMaintenanceExempt,
		submitNewDocument as createNewDocument,
		saveDocumentAsTemplate,
	} from './sidebar-actions';

	type TemplateItem = {
		id: string;
		name: string;
		emoji: string | null;
	};

	interface Props {
		collections: CollectionItem[];
		tags?: TagItem[];
		stars?: StarItem[];
		pins?: PinItem[];
		/** Team document templates offered in the "+" new-document menu. */
		templates?: TemplateItem[];
		currentDocumentId?: string;
		collapsed?: boolean;
		/** Whether the current user can create/edit content */
		canWrite?: boolean;
		/** Whether the current user holds `collection.share` (folder-share action). */
		canShareFolder?: boolean;
		/** Whether the current user holds `document.send` ("Senden an" action). */
		canSend?: boolean;
	}

	let {
		collections,
		tags = [],
		stars = [],
		pins = [],
		templates = [],
		currentDocumentId,
		collapsed = false,
		canWrite = true,
		canShareFolder = false,
		canSend = false,
	}: Props = $props();

	let activeTagFilter = $state<string | null>(null);

	const layout = new SidebarLayout(() => collections);
	const { expandedCollections, expandedDocs } = layout;

	// Optimistic pin state
	const pinOverrides = $state(new Map<string, boolean>());
	// The exemption is a rule for the rating: offered by capability, not by write access.
	const setMaintenanceExempt = $derived(
		canClient(page.data.capabilities ?? [], 'settings.maintenance')
			? setCollectionMaintenanceExempt
			: undefined
	);
	const serverPinnedIds = $derived(new Set(pins.map((p) => p.id)));

	function isPinned(docId: string): boolean {
		if (pinOverrides.has(docId)) return pinOverrides.get(docId)!;
		return serverPinnedIds.has(docId);
	}

	async function togglePin(documentId: string, e?: MouseEvent): Promise<void> {
		e?.preventDefault();
		e?.stopPropagation();
		const currently = isPinned(documentId);
		const endpoint = currently ? '/api/pins.delete' : '/api/pins.create';
		pinOverrides.set(documentId, !currently);

		try {
			const res = await fetch(endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ documentId }),
			});
			if (!res.ok) {
				pinOverrides.delete(documentId);
			} else {
				await invalidate('app:collections');
				pinOverrides.delete(documentId);
			}
		} catch {
			pinOverrides.delete(documentId);
		}
	}

	/** Depth-first ancestor IDs of `targetId`; null when not found in the subtree. */
	function findAncestors(
		nodes: DocumentItem[],
		targetId: string,
		path: string[] = []
	): string[] | null {
		for (const node of nodes) {
			if (node.id === targetId) return path;
			const found = findAncestors(node.children, targetId, [...path, node.id]);
			if (found !== null) return found;
		}
		return null;
	}

	// Auto-expand the path to the active document whenever it changes.
	$effect(() => {
		const docId = currentDocId;
		if (!docId) return;
		for (const col of collections) {
			const ancestors = findAncestors(col.documents, docId);
			if (ancestors) {
				for (const id of ancestors) expandedDocs.add(id);
				break;
			}
		}
	});

	// Server-derived base set — reactive to prop changes
	const serverStarredIds = $derived(new Set(stars.map((s) => s.documentId)));

	// Optimistic overrides: documentId → true (starred) | false (unstarred)
	const starOverrides = $state(new Map<string, boolean>());

	/** Returns the effective star state for a document (local override wins) */
	function isStarred(docId: string): boolean {
		if (starOverrides.has(docId)) return starOverrides.get(docId)!;
		return serverStarredIds.has(docId);
	}

	async function toggleStar(documentId: string, e?: MouseEvent): Promise<void> {
		e?.preventDefault();
		e?.stopPropagation();
		const currently = isStarred(documentId);
		const endpoint = currently ? '/api/stars.delete' : '/api/stars.create';

		// Optimistic update
		starOverrides.set(documentId, !currently);

		try {
			const res = await fetch(endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ documentId }),
			});
			if (!res.ok) {
				starOverrides.delete(documentId);
			} else {
				await invalidate('app:collections');
				// Clear override once server data is fresh
				starOverrides.delete(documentId);
			}
		} catch {
			starOverrides.delete(documentId);
		}
	}

	let showNewCollectionInput = $state(false);
	let newCollectionName = $state('');
	let newCollectionLoading = $state(false);
	let newCollectionError = $state<string | null>(null);
	let documentError = $state<string | null>(null);

	let newCollectionInputEl = $state<HTMLInputElement | null>(null);

	const currentDocId = $derived(
		currentDocumentId ?? page.url.pathname.match(/\/doc\/([^/]+)/)?.[1] ?? null
	);

	// ── Drag-to-Reorder ─────────────────────────────────────────────
	let localOrder = $state<string[]>([]);

	/**
	 * Local mirror of the `collections` prop — optimistic DnD writes here so
	 * the sidebar re-renders instantly, without the POST + invalidate
	 * roundtrip. `pendingMutations` gates the resync: while a mutation is in
	 * flight the still-stale prop must not overwrite the optimistic state;
	 * after `invalidate('app:collections')` the resync effect copies it back.
	 */
	let localCollections = $state<CollectionItem[]>([]);
	let pendingMutations = $state(0);

	$effect(() => {
		// Only react to `collections` changes (server updates).
		// Read localOrder via untrack so drag-reorders don't trigger this effect.
		const serverIds = new Set(collections.map((c) => c.id));
		const current = untrack(() => localOrder);
		const filtered = current.filter((id) => serverIds.has(id));
		const added = collections.filter((c) => !current.includes(c.id)).map((c) => c.id);
		localOrder = [...filtered, ...added];
	});

	$effect(() => {
		// Resync the document tree from the server unless an optimistic mutation
		// is still in flight (it would clobber the user-facing state).
		const serverCollections = collections;
		if (untrack(() => pendingMutations) === 0) {
			localCollections = cloneCollections(serverCollections);
		}
	});

	const orderedCollections = $derived(
		localOrder
			.map((id) => localCollections.find((c) => c.id === id))
			.filter(Boolean) as CollectionItem[]
	);

	let draggingId = $state<string | null>(null);
	let dragOverId = $state<string | null>(null);
	let dragOverEdge = $state<'top' | 'bottom'>('bottom');

	const COLLECTION_DRAG_MIME = 'application/x-orimora-collection';

	/*
	 * Collection reorder = native HTML5 DnD next to Pragmatic-DnD doc drags.
	 * Guards MUST NOT rely on `dndTreeState.isDragging`: a doc dragstart
	 * bubbles up to this <li>, and Pragmatic resets its state in the window
	 * CAPTURE phase — before our bubble-phase drop handler runs. Instead:
	 * onDragStart ignores drags not starting on the <li> itself (doc drags
	 * target the doc row), and onDragOver/onDrop require the MIME marker
	 * (also keeps desktop file-drags from painting the reorder indicator).
	 */
	function onDragStart(e: DragEvent, id: string): void {
		if (e.target !== e.currentTarget) return;
		draggingId = id;
		e.dataTransfer?.setData(COLLECTION_DRAG_MIME, id);
		if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
	}

	function isCollectionDrag(e: DragEvent): boolean {
		return e.dataTransfer?.types.includes(COLLECTION_DRAG_MIME) ?? false;
	}

	function onDragOver(e: DragEvent, id: string): void {
		if (!isCollectionDrag(e)) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		if (id !== draggingId) {
			dragOverId = id;
			// Upper half of the ROW (not the <li> — that grows when expanded)
			// → insert above; lower half (or over the doc list) → below.
			const row = (e.currentTarget as HTMLElement).querySelector('.collection-row');
			const rect = (row ?? (e.currentTarget as HTMLElement)).getBoundingClientRect();
			dragOverEdge = e.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom';
		}
	}

	function onDragLeave(): void {
		dragOverId = null;
	}

	function onDrop(e: DragEvent, targetId: string): void {
		if (!isCollectionDrag(e)) return;
		e.preventDefault();
		const dragged = draggingId;
		draggingId = null;
		dragOverId = null;
		if (!dragged || dragged === targetId) return;
		const next = insertRelativeTo(localOrder, dragged, targetId, dragOverEdge);
		localOrder = next;
		void persistOrder(next);
	}

	function onDragEnd(): void {
		draggingId = null;
		dragOverId = null;
	}

	async function persistOrder(order: string[]): Promise<void> {
		await reorderCollections(order);
	}

	// ── Pragmatic DnD: cross-collection drop targets + global drop monitor ─

	/** Reactive UUID of the collection currently hovered by a doc-drag (for the cross-collection tint). */
	let docDropOverCollectionId = $state<string | null>(null);

	/**
	 * Subscribe to the global doc-drag state lifetime so that on unmount the
	 * shared monitor can be torn down (it is reference-counted in dnd-tree).
	 */
	$effect(() => dndTreeState.subscribe());

	/**
	 * Cross-collection drop targets bind per-row via `use:collectionDropTarget`
	 * — the action's destroy lifecycle handles collection add/remove. The two
	 * callbacks below own the hover state read by `data-doc-drop-target`.
	 */
	function onDocDragEnterCollection(collectionId: string): void {
		docDropOverCollectionId = collectionId;
	}

	function onDocDragLeaveCollection(collectionId: string): void {
		if (docDropOverCollectionId === collectionId) docDropOverCollectionId = null;
	}

	/**
	 * Inner <nav> ref — the auto-scroller binds here, NOT on the <aside>: the
	 * aside has `overflow: hidden` (zero scroll range, pragmatic-dnd warns),
	 * while the nav has `overflow-y: auto` and is the real scroll container.
	 */
	let scrollEl = $state<HTMLElement | undefined>(undefined);

	$effect(() => {
		if (!scrollEl) return;
		return autoScrollForElements({
			element: scrollEl,
			canScroll: ({ source }) => isDocDragData(source.data),
		});
	});

	/**
	 * Single global drop monitor: for every doc drop (Pragmatic DnD only) it
	 * takes the innermost dropTarget — `doc-target` → reorder API (before /
	 * after / into), `collection-target` → move-to-collection root API.
	 * Cycle prevention already happened via canDrop; only legal drops remain.
	 */
	$effect(() => {
		return monitorForElements({
			canMonitor: ({ source }) => isDocDragData(source.data),
			/*
			 * Why everything inside this handler is wrapped in `queueMicrotask`:
			 *
			 * Pragmatic DnD installs a "honey pot" element in the browser's top
			 * layer (via popover="manual") on dragstart and tears it down in its
			 * own onDrop *after* this user-supplied callback returns. If we
			 * mutate the DOM synchronously here (which the optimistic update
			 * does — `localCollections = next` triggers an immediate Svelte
			 * re-render) we corrupt the post-drag cleanup ordering and the
			 * top-layer popover element can stick around, intercepting clicks
			 * for ANY element underneath it for the rest of the page lifetime.
			 *
			 * The user-visible symptoms were: tag dropdowns wouldn't dismiss,
			 * TipTap table-bubble buttons swallowed clicks, editor selection
			 * stopped responding — all "after a drag-and-drop, click handling
			 * dies until full page reload".
			 *
			 * Returning from onDrop synchronously lets Pragmatic DnD finish its
			 * internal teardown on the same tick. The microtask runs immediately
			 * after, so the user perceives no extra latency (~0.1 ms).
			 */
			onDrop: ({ source, location }) => {
				if (!isDocDragData(source.data)) return;
				const draggedId = source.data.id;
				const innermost = location.current.dropTargets[0];
				if (!innermost) return;
				const targetData = innermost.data as Record<string, unknown>;

				if (targetData.kind === 'orimora.doc-target') {
					const docTargetId = targetData.docId as string;
					const instruction: Instruction | null = extractInstruction(targetData);
					if (!instruction || instruction.type === 'instruction-blocked') return;

					const position = instructionToPosition(instruction.type);
					if (!position) {
						toast.error(m.dnd_move_error());
						return;
					}

					queueMicrotask(() => {
						// Optimistic apply — capture rollback snapshot first so a failure
						// can revert without re-fetching the whole sidebar.
						const snapshot = localCollections;
						const next = applyOptimisticDrop(localCollections, draggedId, {
							type: 'reorder',
							targetId: docTargetId,
							position,
						});
						// `===` means the helper rejected the move (cycle, missing target).
						// Bail without firing the server — nothing changed.
						if (next === snapshot) return;
						localCollections = next;
						pendingMutations += 1;

						void (async () => {
							try {
								const res = await fetch('/api/documents.reorder', {
									method: 'POST',
									headers: { 'Content-Type': 'application/json' },
									body: JSON.stringify({
										id: draggedId,
										targetId: docTargetId,
										position,
									}),
								});
								if (!res.ok) {
									localCollections = snapshot;
									toast.error(
										instruction.type === 'make-child'
											? m.dnd_cycle_error()
											: m.dnd_reorder_error()
									);
									return;
								}
								await invalidate('app:collections');
							} catch {
								localCollections = snapshot;
								toast.error(m.dnd_reorder_error());
							} finally {
								pendingMutations -= 1;
							}
						})();
					});
					return;
				}

				if (targetData.kind === 'orimora.collection-target') {
					const targetCollectionId = targetData.collectionId as string;

					queueMicrotask(() => {
						const snapshot = localCollections;
						const next = applyOptimisticDrop(localCollections, draggedId, {
							type: 'collection',
							collectionId: targetCollectionId,
						});
						if (next === snapshot) return;
						localCollections = next;
						pendingMutations += 1;

						void (async () => {
							try {
								const res = await fetch('/api/documents.move', {
									method: 'POST',
									headers: { 'Content-Type': 'application/json' },
									body: JSON.stringify({
										id: draggedId,
										collectionId: targetCollectionId,
										parentDocumentId: null,
									}),
								});
								if (!res.ok) {
									localCollections = snapshot;
									toast.error(m.dnd_move_error());
									return;
								}
								await invalidate('app:collections');
							} catch {
								localCollections = snapshot;
								toast.error(m.dnd_move_error());
							} finally {
								pendingMutations -= 1;
							}
						})();
					});
				}
			},
		});
	});

	/**
	 * Maps a tree-item Instruction `type` to the existing reorder API's
	 * `position` parameter. `reparent` is treated like `reorder-below` —
	 * the server's reorderDocument derives the new parent from the target,
	 * so the same payload works whether the user wanted to reparent or
	 * just reorder.
	 */
	function instructionToPosition(type: Instruction['type']): 'before' | 'after' | 'into' | null {
		switch (type) {
			case 'reorder-above':
				return 'before';
			case 'reorder-below':
			case 'reparent':
				return 'after';
			case 'make-child':
				return 'into';
			default:
				return null;
		}
	}

	// ── Top-level doc keyboard reorder ───────────────────────────────
	async function moveTopLevelDoc(
		id: string,
		position: 'before' | 'after',
		targetId: string
	): Promise<void> {
		try {
			const res = await fetch('/api/documents.reorder', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id, targetId, position }),
			});
			if (!res.ok) toast.error(m.dnd_reorder_error());
			else await invalidate('app:collections');
		} catch {
			toast.error(m.dnd_reorder_error());
		}
	}

	// ── Document menu actions ────────────────────────────────────────
	// Open/close state and outside-click handling are now owned by Bits UI
	// inside `Doc{Context,Dropdown}Menu`. Only the action wrappers remain here
	// because they are bound into the shared `buildDocumentMenuItems` builder.

	async function doArchiveDoc(id: string): Promise<void> {
		await archiveDocument(id);
	}

	/**
	 * Recursively counts a document's descendants in the in-memory tree.
	 * Used to surface the cascade warning in the trash-confirmation dialog
	 * without an extra server round-trip.
	 */
	function countDescendants(nodes: DocumentItem[]): number {
		let n = 0;
		for (const node of nodes) {
			n += 1 + countDescendants(node.children);
		}
		return n;
	}

	function findDocInCollections(targetId: string): DocumentItem | null {
		function search(nodes: DocumentItem[]): DocumentItem | null {
			for (const node of nodes) {
				if (node.id === targetId) return node;
				const found = search(node.children);
				if (found) return found;
			}
			return null;
		}
		for (const col of collections) {
			const hit = search(col.documents);
			if (hit) return hit;
		}
		return null;
	}

	async function doDeleteDoc(id: string, title: string | null): Promise<void> {
		const found = findDocInCollections(id);
		const descendantCount = found ? countDescendants(found.children) : 0;
		await trashDocument(id, title, descendantCount);
	}

	async function doDuplicateDoc(id: string): Promise<void> {
		await duplicateDocument(id);
	}

	// ── Collection menu actions ──────────────────────────────────────
	let importingCollectionId = $state<string | null>(null);
	let importLoading = $state(false);
	let importError = $state<string | null>(null);
	let importFileInput: HTMLInputElement | undefined = $state();

	async function doArchiveCollection(id: string): Promise<void> {
		await archiveCollection(id);
	}

	async function doDeleteCollection(id: string, name: string): Promise<void> {
		await deleteCollection(id, name);
	}

	async function doImportZip(collectionId: string, file: File): Promise<void> {
		importingCollectionId = collectionId;
		importLoading = true;
		importError = null;
		const result = await importZipToCollection(collectionId, file);
		if (!result.success) importError = result.error ?? null;
		importLoading = false;
		importingCollectionId = null;
		if (importFileInput) importFileInput.value = '';
	}

	function triggerImport(collectionId: string): void {
		if (importFileInput) {
			importFileInput.dataset.collectionId = collectionId;
			importFileInput.click();
		}
	}

	// ── Collection rename ────────────────────────────────────────────
	let renameModalCollection = $state<CollectionItem | null>(null);

	function doRenameCollection(collectionId: string): void {
		renameModalCollection = collections.find((c) => c.id === collectionId) ?? null;
	}

	// ── Collection access management ─────────────────────────────────
	let accessModalCollection = $state<CollectionItem | null>(null);

	function doManageAccess(collectionId: string): void {
		const col = collections.find((c) => c.id === collectionId) ?? null;
		accessModalCollection = col;
	}

	// ── Folder share (connect folder to a static site / CMS) ─────────
	let shareModalCollection = $state<CollectionItem | null>(null);

	function doShareFolder(collectionId: string): void {
		shareModalCollection = collections.find((c) => c.id === collectionId) ?? null;
	}

	// ── "Senden an" (send a document to a push endpoint) ─────────────
	let sendToTarget = $state<{ id: string; title: string | null } | null>(null);

	function doSendTo(id: string, title: string | null): void {
		sendToTarget = { id, title };
	}

	function handleImportFileChange(e: Event): void {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		const collId = input.dataset.collectionId;
		if (file && collId) {
			void doImportZip(collId, file);
		}
	}

	function toggleCollection(id: string): void {
		if (expandedCollections.has(id)) {
			expandedCollections.delete(id);
		} else {
			expandedCollections.add(id);
		}
	}

	function openNewCollectionForm(): void {
		showNewCollectionInput = true;
		newCollectionName = '';
		newCollectionError = null;
	}

	function cancelNewCollection(): void {
		showNewCollectionInput = false;
		newCollectionName = '';
		newCollectionError = null;
	}

	async function submitNewCollection(): Promise<void> {
		const name = newCollectionName.trim();
		if (!name || newCollectionLoading) return;

		newCollectionLoading = true;
		newCollectionError = null;

		try {
			const res = await fetch('/api/collections.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name }),
			});

			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(data.error ?? `HTTP ${res.status}`);
			}

			showNewCollectionInput = false;
			newCollectionName = '';
			await invalidate('app:collections');
			toast.success(m.sidebar_toast_collection_created());
		} catch (err) {
			newCollectionError =
				err instanceof Error ? err.message : m.sidebar_toast_collection_create_failed();
		} finally {
			newCollectionLoading = false;
		}
	}

	async function submitNewDocument(
		collectionId: string,
		parentDocumentId: string | null = null,
		templateId: string | null = null
	): Promise<void> {
		documentError = null;
		const newId = await createNewDocument(collectionId, parentDocumentId, templateId);
		if (newId) {
			expandedCollections.add(collectionId);
			await goto(`/doc/${newId}`);
		}
	}

	async function doSaveAsTemplate(id: string): Promise<void> {
		await saveDocumentAsTemplate(id);
	}

	function handleNewCollectionKeydown(e: KeyboardEvent): void {
		if (e.key === 'Enter') {
			e.preventDefault();
			submitNewCollection();
		} else if (e.key === 'Escape') {
			cancelNewCollection();
		}
	}

	$effect(() => {
		if (showNewCollectionInput) {
			newCollectionInputEl?.focus();
		}
	});
</script>

{#snippet iconFolder()}
	<svg
		width="14"
		height="14"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
	</svg>
{/snippet}

{#snippet iconPlus(size: number)}
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2.5"
		stroke-linecap="round"
		aria-hidden="true"
	>
		<line x1="12" y1="5" x2="12" y2="19" />
		<line x1="5" y1="12" x2="19" y2="12" />
	</svg>
{/snippet}

{#snippet iconClose(size: number)}
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2.5"
		stroke-linecap="round"
		aria-hidden="true"
	>
		<line x1="18" y1="6" x2="6" y2="18" />
		<line x1="6" y1="6" x2="18" y2="18" />
	</svg>
{/snippet}

{#snippet iconDots()}
	<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
		<circle cx="5" cy="12" r="1.5" />
		<circle cx="12" cy="12" r="1.5" />
		<circle cx="19" cy="12" r="1.5" />
	</svg>
{/snippet}

<aside class="sidebar" class:collapsed aria-label="Navigation sidebar">
	<input
		bind:this={importFileInput}
		type="file"
		accept=".zip"
		class="visually-hidden"
		onchange={handleImportFileChange}
		aria-hidden="true"
		tabindex="-1"
	/>
	<nav bind:this={scrollEl}>
		{#if pins.length > 0}
			<SidebarPinnedSection
				{pins}
				pinsExpanded={layout.pinsExpanded}
				{currentDocId}
				{isPinned}
				onToggleExpanded={() => (layout.pinsExpanded = !layout.pinsExpanded)}
				onTogglePin={togglePin}
			/>
		{/if}

		{#if stars.length > 0}
			<SidebarStarredSection
				{stars}
				starsExpanded={layout.starsExpanded}
				{currentDocId}
				onToggleExpanded={() => (layout.starsExpanded = !layout.starsExpanded)}
				onUnstar={toggleStar}
			/>
		{/if}

		<ul class="collection-list" role="list">
			{#each orderedCollections as collection (collection.id)}
				{@const isExpanded = expandedCollections.has(collection.id)}
				{@const isDragging = draggingId === collection.id}
				{@const isDragOver = dragOverId === collection.id}
				{@const isDocDropTarget = docDropOverCollectionId === collection.id}
				<li
					class="collection-item"
					class:collection-item--dragging={isDragging}
					class:collection-item--drag-over-top={isDragOver && dragOverEdge === 'top'}
					class:collection-item--drag-over-bottom={isDragOver &&
						dragOverEdge === 'bottom'}
					draggable="true"
					ondragstart={(e) => onDragStart(e, collection.id)}
					ondragover={(e) => onDragOver(e, collection.id)}
					ondragleave={onDragLeave}
					ondrop={(e) => onDrop(e, collection.id)}
					ondragend={onDragEnd}
				>
					<CollectionContextMenu
						collectionId={collection.id}
						collectionName={collection.name}
						{canWrite}
						importLoading={importLoading && importingCollectionId === collection.id}
						onArchive={doArchiveCollection}
						onDelete={doDeleteCollection}
						onImport={triggerImport}
						onRename={canWrite ? doRenameCollection : undefined}
						onManageAccess={canWrite ? doManageAccess : undefined}
						onShareFolder={canShareFolder ? doShareFolder : undefined}
						onNewDocument={canWrite ? (id) => submitNewDocument(id) : undefined}
						maintenanceExempt={collection.maintenanceExempt}
						onSetMaintenanceExempt={setMaintenanceExempt}
					>
						{#snippet trigger({ props })}
							<div
								{...props}
								use:collectionDropTarget={{
									collectionId: collection.id,
									onEnter: onDocDragEnterCollection,
									onLeave: onDocDragLeaveCollection,
								}}
								class="collection-row"
								class:expanded={isExpanded}
								class:collection-row--doc-drop-target={isDocDropTarget}
							>
								<span
									class="drag-handle"
									title={m.sidebar_drag_reorder()}
									aria-hidden="true"
								>
									<svg
										width="10"
										height="14"
										viewBox="0 0 10 14"
										fill="currentColor"
										aria-hidden="true"
									>
										<circle cx="3" cy="2" r="1.2" /><circle
											cx="7"
											cy="2"
											r="1.2"
										/>
										<circle cx="3" cy="7" r="1.2" /><circle
											cx="7"
											cy="7"
											r="1.2"
										/>
										<circle cx="3" cy="12" r="1.2" /><circle
											cx="7"
											cy="12"
											r="1.2"
										/>
									</svg>
								</span>
								<button
									class="collection-toggle"
									onclick={() => toggleCollection(collection.id)}
									aria-expanded={isExpanded}
									aria-label="{isExpanded
										? m.sidebar_collapse()
										: m.sidebar_expand()} {collection.name}"
								>
									<span
										class="arrow"
										class:expanded={isExpanded}
										aria-hidden="true"
									>
										<svg
											width="10"
											height="10"
											viewBox="0 0 24 24"
											fill="currentColor"
											aria-hidden="true"
										>
											<path d="M8 5l8 7-8 7z" />
										</svg>
									</span>
									<span class="collection-icon" aria-hidden="true">
										{#if collection.icon}
											{collection.icon}
										{:else}
											{@render iconFolder()}
										{/if}
									</span>
									<span class="collection-name">{collection.name}</span>
									{#if collection.isRestricted}
										<span
											class="collection-lock"
											title={m.collection_access_lock_icon_title()}
											aria-label={m.collection_access_lock_icon_title()}
										>
											<svg
												width="10"
												height="10"
												viewBox="0 0 24 24"
												fill="none"
												stroke="currentColor"
												stroke-width="2.5"
												stroke-linecap="round"
												aria-hidden="true"
											>
												<rect
													x="3"
													y="11"
													width="18"
													height="11"
													rx="2"
													ry="2"
												/>
												<path d="M7 11V7a5 5 0 0 1 10 0v4" />
											</svg>
										</span>
									{/if}
								</button>
								{#if collection.tags && collection.tags.length > 0}
									<div class="collection-tags" aria-label="Collection tags">
										{#each collection.tags as tag (tag.id)}
											<a
												href="/search?tag={encodeURIComponent(tag.name)}"
												draggable="false"
												class="collection-tag-chip"
												class:collection-tag-chip--colored={!!tag.color}
												style={tag.color
													? `--tag-c: ${tag.color}`
													: undefined}
												onclick={(e) => e.stopPropagation()}
											>
												#{tag.name}
											</a>
										{/each}
									</div>
								{/if}

								<div class="row-actions">
									{#if canWrite}
										{#if templates.length > 0}
											<NewDocumentMenu
												{templates}
												onBlank={() => submitNewDocument(collection.id)}
												onTemplate={(templateId) =>
													submitNewDocument(
														collection.id,
														null,
														templateId
													)}
											>
												{#snippet trigger({ props })}
													<button
														{...props}
														class="action-btn"
														title={m.sidebar_new_doc_in({
															name: collection.name,
														})}
														aria-label={m.sidebar_new_doc_in({
															name: collection.name,
														})}
													>
														{@render iconPlus(12)}
													</button>
												{/snippet}
											</NewDocumentMenu>
										{:else}
											<button
												class="action-btn"
												onclick={() => submitNewDocument(collection.id)}
												title={m.sidebar_new_doc_in({
													name: collection.name,
												})}
												aria-label={m.sidebar_new_doc_in({
													name: collection.name,
												})}
											>
												{@render iconPlus(12)}
											</button>
										{/if}
									{/if}
									<div class="collection-menu-wrap">
										<CollectionDropdownMenu
											collectionId={collection.id}
											collectionName={collection.name}
											{canWrite}
											importLoading={importLoading &&
												importingCollectionId === collection.id}
											onArchive={doArchiveCollection}
											onDelete={doDeleteCollection}
											onImport={triggerImport}
											onRename={canWrite ? doRenameCollection : undefined}
											onManageAccess={canWrite ? doManageAccess : undefined}
											onShareFolder={canShareFolder
												? doShareFolder
												: undefined}
											onNewDocument={canWrite
												? (id) => submitNewDocument(id)
												: undefined}
											maintenanceExempt={collection.maintenanceExempt}
											onSetMaintenanceExempt={setMaintenanceExempt}
										>
											{#snippet trigger({ props })}
												<button
													{...props}
													class="action-btn"
													title={m.sidebar_more_options_for({
														name: collection.name,
													})}
													aria-label={m.sidebar_more_options_for({
														name: collection.name,
													})}
												>
													{@render iconDots()}
												</button>
											{/snippet}
										</CollectionDropdownMenu>
									</div>
								</div>
							</div>
						{/snippet}
					</CollectionContextMenu>

					{#if isExpanded}
						<ul class="document-list" role="list">
							{#each collection.documents as doc, i (doc.id)}
								<DocTreeNode
									{doc}
									collectionId={collection.id}
									{currentDocId}
									{canWrite}
									{expandedDocs}
									{isStarred}
									{isPinned}
									onToggleStar={toggleStar}
									onTogglePin={togglePin}
									onAddSubdoc={submitNewDocument}
									onDuplicate={doDuplicateDoc}
									onArchive={doArchiveDoc}
									onTrash={doDeleteDoc}
									onSaveAsTemplate={canWrite ? doSaveAsTemplate : undefined}
									onSendTo={canSend ? doSendTo : undefined}
									onMoveUp={i > 0 && collection.documents[i - 1]
										? () =>
												moveTopLevelDoc(
													doc.id,
													'before',
													collection.documents[i - 1]!.id
												)
										: null}
									onMoveDown={i < collection.documents.length - 1 &&
									collection.documents[i + 1]
										? () =>
												moveTopLevelDoc(
													doc.id,
													'after',
													collection.documents[i + 1]!.id
												)
										: null}
									isLastSibling={i === collection.documents.length - 1}
								/>
							{/each}

							{#if collection.documents.length === 0}
								<li class="empty-hint">{m.sidebar_no_documents()}</li>
							{/if}
						</ul>
					{/if}
				</li>
			{/each}
		</ul>

		<div class="sidebar-archive-nav">
			<a
				href="/archive"
				class="sidebar-archive-link"
				aria-current={page.url.pathname === '/archive' ? 'page' : undefined}
			>
				<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
					<path
						d="M2 4h12v9H2z"
						stroke="currentColor"
						stroke-width="1.25"
						stroke-linejoin="round"
					/>
					<path
						d="M1 2h14v3H1z"
						stroke="currentColor"
						stroke-width="1.25"
						stroke-linejoin="round"
					/>
					<path
						d="M7 8h2"
						stroke="currentColor"
						stroke-width="1.25"
						stroke-linecap="round"
					/>
				</svg>
				{m.sidebar_archive()}
			</a>
		</div>

		{#if tags.length > 0}
			<SidebarTagsSection
				{tags}
				tagsExpanded={layout.tagsExpanded}
				{activeTagFilter}
				onToggleExpanded={() => (layout.tagsExpanded = !layout.tagsExpanded)}
				onTagClick={(tagId, tagName) => {
					activeTagFilter = activeTagFilter === tagId ? null : tagId;
					if (activeTagFilter) goto(`/search?tag=${encodeURIComponent(tagName)}`);
				}}
				onToggleFavorite={async (tagId) => {
					await fetch('/api/tags.favorite', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ id: tagId }),
					});
					await invalidate('app:user');
				}}
			/>
		{/if}

		<SidebarNewCollectionForm
			{canWrite}
			showInput={showNewCollectionInput}
			bind:name={newCollectionName}
			loading={newCollectionLoading}
			error={newCollectionError}
			bind:inputEl={newCollectionInputEl}
			onSubmit={submitNewCollection}
			onCancel={cancelNewCollection}
			onKeydown={handleNewCollectionKeydown}
			onOpenForm={openNewCollectionForm}
		/>
	</nav>

	{#if documentError}
		<div class="error-banner" role="alert">
			<span>{documentError}</span>
			<button onclick={() => (documentError = null)} aria-label={m.sidebar_dismiss_error()}>
				{@render iconClose(12)}
			</button>
		</div>
	{/if}
</aside>

{#if renameModalCollection}
	<CollectionRenameModal
		collectionId={renameModalCollection.id}
		currentName={renameModalCollection.name}
		open={true}
		onclose={() => (renameModalCollection = null)}
	/>
{/if}

{#if accessModalCollection}
	<CollectionAccessModal
		collectionId={accessModalCollection.id}
		collectionName={accessModalCollection.name}
		open={true}
		onclose={() => {
			accessModalCollection = null;
			void invalidate('app:collections');
		}}
	/>
{/if}

{#if shareModalCollection}
	<FolderShareModal
		collectionId={shareModalCollection.id}
		collectionName={shareModalCollection.name}
		open={true}
		onclose={() => (shareModalCollection = null)}
	/>
{/if}

{#if sendToTarget}
	<SendToModal
		documentId={sendToTarget.id}
		documentTitle={sendToTarget.title}
		open={true}
		onclose={() => (sendToTarget = null)}
	/>
{/if}

<style>
	.sidebar {
		display: flex;
		flex-direction: column;
		width: 100%;
		height: 100%;
		overflow: hidden;
		font-size: 13px;
		color: var(--color-sidebar-text, #374151);
	}

	.sidebar.collapsed {
		display: none;
	}

	nav {
		flex: 1;
		overflow-y: auto;
		overflow-x: hidden;
		padding: 8px 0;
		display: flex;
		flex-direction: column;
	}

	/* ── Collection list ── */

	.collection-list,
	.document-list,
	.child-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.collection-item {
		margin: 1px 0;
	}

	.collection-row {
		position: relative;
		display: flex;
		align-items: center;
		height: 32px;
		margin: 0 4px;
		border-radius: 6px;
		transition: background 0.1s;
	}

	.collection-row:hover {
		--row-bg: var(--color-sidebar-item-hover);
		background: var(--color-sidebar-item-hover);
	}

	.collection-lock {
		display: inline-flex;
		align-items: center;
		color: var(--color-text-tertiary, #9ca3af);
		flex-shrink: 0;
		margin-left: 2px;
	}

	.collection-toggle {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 100%;
		padding: 0 4px 0 6px;
		border: none;
		background: transparent;
		color: inherit;
		font-size: inherit;
		font-family: inherit;
		cursor: pointer;
		text-align: left;
		min-width: 0;
		border-radius: 6px;
	}

	.arrow {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 16px;
		height: 16px;
		color: var(--color-text-tertiary);
		transition: transform 0.15s ease;
	}

	.arrow.expanded {
		transform: rotate(90deg);
	}

	.collection-icon {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 16px;
		height: 16px;
		font-size: 14px;
		line-height: 1;
		color: var(--color-text-secondary);
	}

	.collection-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 500;
		color: var(--color-text);
	}

	/* ── Drag handle ── */
	.drag-handle {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 14px;
		height: 28px;
		cursor: grab;
		color: transparent;
		transition: color 0.12s;
		margin-left: 2px;
	}

	.collection-row:hover .drag-handle {
		color: var(--color-text-tertiary);
	}

	.drag-handle:active {
		cursor: grabbing;
	}

	/* ── Drag DnD states ── */
	.collection-item--dragging {
		opacity: 0.4;
	}

	/* Insertion line on the edge the drop will actually use (see onDragOver). */
	.collection-item--drag-over-top > .collection-row {
		border-top: 2px solid var(--color-accent);
	}

	.collection-item--drag-over-bottom > .collection-row {
		border-bottom: 2px solid var(--color-accent);
	}

	/* Cross-collection doc drop highlight — set by Pragmatic-DnD hover state */
	.collection-row--doc-drop-target {
		background: color-mix(in srgb, var(--color-accent, #3b82f6) 12%, transparent);
		border-radius: 6px;
		outline: 1.5px solid color-mix(in srgb, var(--color-accent, #3b82f6) 40%, transparent);
	}

	.collection-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		padding: 3px 8px 4px 30px;
	}

	.collection-tag-chip {
		display: inline-block;
		font-size: 10px;
		line-height: 1.5;
		padding: 0 5px;
		border-radius: 3px;
		background: var(--color-accent-subtle, rgba(59, 130, 246, 0.08));
		color: var(--color-accent, #3b82f6);
		text-decoration: none;
		transition: background 0.1s;

		&:hover {
			background: var(--color-accent-subtle-hover, rgba(59, 130, 246, 0.15));
		}
	}

	.collection-tag-chip--colored {
		background: color-mix(in srgb, var(--tag-c) 24%, var(--color-surface));
		color: var(--color-text);
		border: 1px solid color-mix(in srgb, var(--tag-c) 42%, transparent);

		&:hover {
			background: color-mix(in srgb, var(--tag-c) 32%, var(--color-surface));
		}
	}

	/* ── Row action buttons (hover-reveal) ── */

	/* Out of the row's flow, so the collection name keeps the full width. */
	.row-actions {
		position: absolute;
		inset: 0 0 0 auto;
		display: flex;
		align-items: center;
		gap: 1px;
		padding-right: 4px;
		border-radius: 0 6px 6px 0;
		background: var(--row-bg, var(--color-sidebar-bg));
		box-shadow: -8px 0 6px var(--row-bg, var(--color-sidebar-bg));
		opacity: 0;
		pointer-events: none;
		transition: opacity 0.1s;
	}

	.collection-row:is(:hover, :focus-within, :has([data-state='open'])) .row-actions {
		opacity: 1;
		pointer-events: auto;
	}

	.action-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--color-text-tertiary);
		cursor: pointer;
		padding: 0;
		transition:
			background 0.1s,
			color 0.1s;
		flex-shrink: 0;
	}

	.action-btn:hover {
		background: var(--color-sidebar-item-hover);
		color: var(--color-text);
	}

	.action-btn--active,
	.action-btn[data-state='open'] {
		background: var(--color-sidebar-item-hover);
		color: var(--color-text);
		opacity: 1 !important;
		pointer-events: auto !important;
	}

	.collection-menu-wrap {
		position: relative;
	}

	/* ── Document list (top-level container — indent + guide line) ── */

	.document-list {
		/*
		 * Aligns root docs under the collection icon.
		 * Indent: drag-margin 2 + drag-width 14 + toggle-padding 6 + arrow 16 + gap 6 = 44px.
		 * Guide line at 44px, root doc rows start at margin-left + 4px (row-margin).
		 */
		margin: 2px 0 2px 44px;
		border-left: 1.5px solid var(--color-border);
	}

	/* ── Empty state ── */

	.empty-hint {
		/* Aligned with doc icon position (6px link-padding inside indented list) */
		padding: 4px 8px 4px 10px;
		color: var(--color-text-tertiary);
		font-size: 12px;
		font-style: italic;
	}

	/* Archive: after collections, before Tags; same visual rhythm as section separators */
	.sidebar-archive-nav {
		margin: var(--space-2) 4px 0;
		padding: var(--space-2) 0 var(--space-1);
		border-top: 1px solid var(--color-border, #e5e7eb);
	}

	.sidebar-archive-link {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		padding: var(--space-2, 8px) var(--space-3, 12px);
		min-height: var(--touch-target);
		border-radius: var(--radius-md, 6px);
		font-size: var(--text-sm, 13px);
		color: var(--color-sidebar-text, #374151);
		text-decoration: none;
		transition:
			background var(--transition-fast, 100ms ease),
			color var(--transition-fast);

		&:hover {
			background: var(--color-sidebar-item-hover);
			color: var(--color-text);
			text-decoration: none;
		}

		&[aria-current='page'] {
			background: var(--color-sidebar-item-active, var(--color-accent-subtle));
			color: var(--color-accent);
			font-weight: var(--font-weight-medium, 500);
		}
	}

	.sidebar-archive-link svg {
		flex-shrink: 0;
		color: var(--color-text-tertiary);
	}

	/* ── Error banner ── */

	.error-banner {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 10px;
		margin: 4px 8px;
		background: var(--color-danger-subtle);
		border: 1px solid color-mix(in srgb, var(--color-danger) 35%, transparent);
		border-radius: 6px;
		font-size: 12px;
		color: var(--color-danger);
	}

	.error-banner span {
		flex: 1;
		min-width: 0;
	}

	.error-banner button {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: inherit;
		cursor: pointer;
		flex-shrink: 0;
		padding: 0;
		transition: background 0.1s;
	}

	.error-banner button:hover {
		background: color-mix(in srgb, var(--color-danger) 16%, transparent);
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}
</style>
