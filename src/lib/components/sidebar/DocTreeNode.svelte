<script lang="ts">
	/**
	 * Recursive sidebar tree node for a single document.
	 *
	 * Renders the doc row (icon, title, star, pin, add-subdoc, context/dropdown menus)
	 * and, when expanded, recursively renders each child via the same component.
	 *
	 * Phase 4 DnD: built on Atlassian's pragmatic-drag-and-drop with the
	 * tree-item hitbox. Each node is both a `draggable` and a `dropTargetForElements`.
	 * The actual reorder/move API call is dispatched centrally by the Sidebar's
	 * monitorForElements — this component only declares its capabilities and
	 * paints drop-indicators based on the live `Instruction` from the hitbox.
	 */
	import { SvelteSet } from 'svelte/reactivity';
	import { invalidate } from '$app/navigation';
	import { toast } from '$lib/stores/toast.svelte';
	import * as m from '$lib/paraglide/messages.js';
	import {
		draggable,
		dropTargetForElements,
	} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
	import {
		attachInstruction,
		extractInstruction,
		type Instruction,
		type ItemMode,
	} from '@atlaskit/pragmatic-drag-and-drop-hitbox/tree-item';
	import DocContextMenu from './DocContextMenu.svelte';
	import DocDropdownMenu from './DocDropdownMenu.svelte';
	// Self-import — Vite/Svelte handle circular component imports correctly.
	import DocTreeNode from './DocTreeNode.svelte';
	import type { DocumentItem } from './sidebar-types';
	import { DOC_DRAG_KIND, type DocDragData, isDocDragData } from './dnd-tree.svelte';

	interface Props {
		doc: DocumentItem;
		/** Collection this node belongs to — passed through for subdoc creation. */
		collectionId: string;
		currentDocId: string | null;
		canWrite: boolean;
		/** Shared reactive set owned by Sidebar — mutations here propagate everywhere. */
		expandedDocs: SvelteSet<string>;
		isStarred: (docId: string) => boolean;
		isPinned: (docId: string) => boolean;
		onToggleStar: (docId: string, e: MouseEvent) => Promise<void>;
		onTogglePin: (docId: string, e: MouseEvent) => Promise<void>;
		onAddSubdoc: (collectionId: string, parentId: string) => Promise<void>;
		onDuplicate: (id: string) => Promise<void>;
		onArchive: (id: string) => Promise<void>;
		onTrash: (id: string, title: string | null) => Promise<void>;
		/** Optional: converts the document into a team template (write-only). */
		onSaveAsTemplate?: (id: string) => void | Promise<void>;
		/** Optional: opens the "Senden an" (send-to) picker (gated on document.send). */
		onSendTo?: (id: string, title: string | null) => void;
		/**
		 * Callback for keyboard-accessible "move up" (null = already first, undefined = not available
		 * at this level — e.g. top-level docs rendered directly from Sidebar).
		 */
		onMoveUp?: (() => Promise<void>) | null;
		/**
		 * Callback for keyboard-accessible "move down" (null = already last, undefined = not available
		 * at this level).
		 */
		onMoveDown?: (() => Promise<void>) | null;
		/**
		 * IDs of all ancestor documents (parent, grandparent, …) of this node,
		 * outermost-first. Used both for tree-hitbox level calculation AND for
		 * client-side cycle prevention. Defaults to [] for root-level nodes.
		 */
		ancestorIds?: string[];
		/**
		 * True when this node is the last sibling in its group. The tree hitbox
		 * needs this to enable the "reparent" instruction (drop after the last
		 * child of an expanded parent → moves to grandparent's children).
		 */
		isLastSibling?: boolean;
	}

	let {
		doc,
		collectionId,
		currentDocId,
		canWrite,
		expandedDocs,
		isStarred,
		isPinned,
		onToggleStar,
		onTogglePin,
		onAddSubdoc,
		onDuplicate,
		onArchive,
		onTrash,
		onSaveAsTemplate = undefined,
		onSendTo = undefined,
		onMoveUp = undefined,
		onMoveDown = undefined,
		ancestorIds = [],
		isLastSibling = false,
	}: Props = $props();

	// ── State ────────────────────────────────────────────────────────────────────

	/** Local copy of children — enables optimistic reordering without server round-trip flicker. */
	let localChildren = $state([...doc.children]);
	/** Prevents the sync effect from overwriting localChildren during an in-flight API call. */
	let reordering = $state(false);
	/** DOM ref for the draggable element (whole <li>). */
	let liEl = $state<HTMLLIElement | undefined>(undefined);
	/** DOM ref for the row used as both drag-handle area and drop target. */
	let rowEl = $state<HTMLDivElement | undefined>(undefined);
	/** DOM ref for the dedicated grip — restricts where dragging can start. */
	let dragHandleEl = $state<HTMLSpanElement | undefined>(undefined);
	/** Current drop instruction from the tree-item hitbox while a drag hovers this row. */
	let currentInstruction = $state<Instruction | null>(null);
	/** True while this specific node is the source being dragged. */
	let isDragSource = $state(false);

	/**
	 * Where a `reparent` instruction would land — the target depth, used to
	 * indent the bottom-line indicator so the user sees they're popping up
	 * a level rather than a normal "after" reorder. `null` for any other
	 * instruction so the inline custom-prop just doesn't render.
	 */
	const reparentTargetLevel = $derived(
		currentInstruction?.type === 'reparent' ? currentInstruction.desiredLevel : null
	);

	// ── Derived ──────────────────────────────────────────────────────────────────

	const isExpanded = $derived(expandedDocs.has(doc.id));
	const isActive = $derived(currentDocId === doc.id);
	const hasChildren = $derived(localChildren.length > 0);

	/**
	 * Tree-item hitbox mode — controls which Instructions are returned.
	 *   - 'expanded'      → has visible children; drops below land at end of children
	 *   - 'last-in-group' → last sibling; enables "reparent" when dropping below
	 *   - 'standard'      → everything else
	 */
	const itemMode: ItemMode = $derived(
		isExpanded && hasChildren ? 'expanded' : isLastSibling ? 'last-in-group' : 'standard'
	);

	// ── Effects ──────────────────────────────────────────────────────────────────

	$effect(() => {
		// Sync from server state only when not mid-reorder to avoid optimistic rollback flicker.
		if (!reordering) {
			localChildren = [...doc.children];
		}
	});

	/*
	 * NOTE: dndTreeState.subscribe() is intentionally NOT called here.
	 *
	 * The shared DnD monitor must live for the lifetime of the sidebar (it
	 * carries the `isDragging` flag that the collection-row drop targets read
	 * to suppress native HTML5 drag-over highlights). Subscribing here would
	 * spawn N references — one per visible doc node — and tear the monitor
	 * down/up every time a node remounts during scroll/expand. Sidebar.svelte
	 * holds the single subscription on its $effect.
	 */

	/**
	 * Bind draggable behaviour to the <li>. The drag-handle restricts *where*
	 * the drag can be initiated — clicks on the link/buttons must not start a
	 * drag. We carry the doc's ancestor chain in the payload so drop targets
	 * can run a cheap cycle-prevention check without a server round-trip.
	 */
	$effect(() => {
		if (!liEl || !canWrite) return;
		return draggable({
			element: liEl,
			dragHandle: dragHandleEl ?? undefined,
			getInitialData: (): DocDragData => ({
				kind: DOC_DRAG_KIND,
				id: doc.id,
				ancestorIds,
			}),
			onDragStart: () => {
				isDragSource = true;
			},
			onDrop: () => {
				isDragSource = false;
			},
		});
	});

	/**
	 * Bind drop-target behaviour to the row. We attach a tree-item Instruction
	 * to the data so the central monitor in Sidebar.svelte can pick the right
	 * API path (reorder vs. make-child vs. reparent).
	 *
	 * `canDrop` enforces the two universal rules:
	 *   1. self-drop is meaningless
	 *   2. dropping a parent into its own subtree would create a cycle
	 *
	 * `currentInstruction` is mirrored into local state so the template can
	 * paint the correct indicator (line above / line below / nest tint).
	 */
	$effect(() => {
		if (!rowEl || !canWrite) return;
		return dropTargetForElements({
			element: rowEl,
			canDrop: ({ source }) => {
				if (!isDocDragData(source.data)) return false;
				if (source.data.id === doc.id) return false;
				if (source.data.ancestorIds.includes(doc.id)) return false;
				return true;
			},
			getData: ({ input, element }) =>
				attachInstruction(
					{
						kind: 'orimora.doc-target',
						docId: doc.id,
						collectionId,
						parentDocId: doc.parentDocumentId,
						level: ancestorIds.length,
					},
					{
						input,
						element,
						currentLevel: ancestorIds.length,
						indentPerLevel: 16,
						mode: itemMode,
					}
				),
			onDrag: ({ self }) => {
				currentInstruction = extractInstruction(self.data);
			},
			onDragLeave: () => {
				currentInstruction = null;
			},
			onDrop: () => {
				currentInstruction = null;
			},
		});
	});

	// ── Keyboard reorder ─────────────────────────────────────────────────────────

	/**
	 * Optimistically swaps `localChildren[index]` with its neighbour, calls the
	 * reorder API, and rolls back to server state on error.
	 */
	async function moveChild(index: number, direction: 'up' | 'down'): Promise<void> {
		const swapIndex = direction === 'up' ? index - 1 : index + 1;
		const moved = localChildren[index];
		const target = localChildren[swapIndex];
		if (!moved || !target) return;
		const position = direction === 'up' ? 'before' : 'after';

		const newChildren = [...localChildren];
		newChildren[index] = target;
		newChildren[swapIndex] = moved;
		localChildren = newChildren;
		reordering = true;

		try {
			const res = await fetch('/api/documents.reorder', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: moved.id, targetId: target.id, position }),
			});
			if (res.ok) {
				await invalidate('app:collections');
			} else {
				localChildren = [...doc.children];
				toast.error(m.dnd_reorder_error());
			}
		} catch {
			localChildren = [...doc.children];
			toast.error(m.dnd_reorder_error());
		} finally {
			reordering = false;
		}
	}

	// ── Expand toggle ─────────────────────────────────────────────────────────────

	function toggleExpand(e: MouseEvent): void {
		e.preventDefault();
		e.stopPropagation();
		if (expandedDocs.has(doc.id)) {
			expandedDocs.delete(doc.id);
		} else {
			expandedDocs.add(doc.id);
		}
	}
</script>

{#snippet iconDoc()}
	<svg
		width="13"
		height="13"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
		<polyline points="14 2 14 8 20 8" />
	</svg>
{/snippet}

{#snippet iconArrow()}
	<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
		<path d="M8 5l8 7-8 7z" />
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

{#snippet iconDots()}
	<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
		<circle cx="5" cy="12" r="1.5" />
		<circle cx="12" cy="12" r="1.5" />
		<circle cx="19" cy="12" r="1.5" />
	</svg>
{/snippet}

{#snippet iconStar(filled: boolean)}
	<svg
		width="12"
		height="12"
		viewBox="0 0 24 24"
		fill={filled ? 'currentColor' : 'none'}
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<polygon
			points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"
		/>
	</svg>
{/snippet}

{#snippet iconMapPin(size: number)}
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
		<circle cx="12" cy="10" r="3" />
	</svg>
{/snippet}

{#snippet iconGrip()}
	<svg width="10" height="10" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">
		<circle cx="2.5" cy="2" r="1.2" />
		<circle cx="7.5" cy="2" r="1.2" />
		<circle cx="2.5" cy="7" r="1.2" />
		<circle cx="7.5" cy="7" r="1.2" />
		<circle cx="2.5" cy="12" r="1.2" />
		<circle cx="7.5" cy="12" r="1.2" />
	</svg>
{/snippet}

<li
	bind:this={liEl}
	class="doc-item"
	class:doc-item--dragging={isDragSource}
	data-instruction={currentInstruction?.type ?? null}
	style:--reparent-target-level={reparentTargetLevel}
>
	<DocContextMenu
		docId={doc.id}
		docTitle={doc.title}
		{canWrite}
		onAddSubdoc={canWrite ? (id) => onAddSubdoc(collectionId, id) : undefined}
		{onDuplicate}
		{onArchive}
		{onTrash}
		{onSaveAsTemplate}
		{onSendTo}
		{onMoveUp}
		{onMoveDown}
	>
		{#snippet trigger({ props })}
			<div {...props} bind:this={rowEl} class="doc-row">
				<!-- Drag handle — only rendered when canWrite; activates DnD on the <li> -->
				{#if canWrite}
					<span
						bind:this={dragHandleEl}
						class="drag-handle"
						aria-hidden="true"
						title={m.sidebar_drag_reorder()}
					>
						{@render iconGrip()}
					</span>
				{/if}

				<!--
					Expand toggle (only rendered when children exist). When the
					document is a leaf, we render an invisible spacer of the
					exact same width so the row icon/title column line up
					vertically with parents on the same indent level.
					(Without it, leaf rows shifted 16 px to the left and the
					tree visually "jumped" between leaf and parent siblings.)
				-->
				{#if hasChildren}
					<button
						class="expand-toggle"
						class:expanded={isExpanded}
						onclick={toggleExpand}
						aria-expanded={isExpanded}
						aria-label={isExpanded ? m.sidebar_collapse() : m.sidebar_expand()}
						tabindex="-1"
						type="button"
					>
						{@render iconArrow()}
					</button>
				{:else}
					<span class="expand-spacer" aria-hidden="true"></span>
				{/if}

				<!-- Navigation link.
					 draggable="false" is required because the parent <li> has
					 draggable="true" (set by Pragmatic DnD). Without this hint,
					 Chrome/Safari treat mousedown on the link as a potential drag
					 initiation, delaying or eating the click event. -->
				<a
					href="/doc/{doc.id}"
					draggable="false"
					class="doc-link"
					class:active={isActive}
					aria-current={isActive ? 'page' : undefined}
				>
					<span class="doc-icon" aria-hidden="true">
						{#if doc.emoji}
							{doc.emoji}
						{:else}
							{@render iconDoc()}
						{/if}
					</span>
					<span class="doc-title">{doc.title || m.sidebar_untitled()}</span>
				</a>

				<!-- Star -->
				<button
					class="action-btn doc-star-btn"
					class:starred={isStarred(doc.id)}
					onclick={(e) => onToggleStar(doc.id, e)}
					title={isStarred(doc.id) ? m.sidebar_star_remove() : m.sidebar_star_add()}
					aria-label={isStarred(doc.id)
						? m.sidebar_unstar_label()
						: m.sidebar_star_label()}
					aria-pressed={isStarred(doc.id)}
					type="button"
				>
					{@render iconStar(isStarred(doc.id))}
				</button>

				<!-- Pin -->
				<button
					class="action-btn doc-pin-btn"
					class:pinned={isPinned(doc.id)}
					onclick={(e) => onTogglePin(doc.id, e)}
					title={isPinned(doc.id) ? m.sidebar_pin_remove() : m.sidebar_pin_add()}
					aria-label={isPinned(doc.id)
						? m.sidebar_unpin_label_short()
						: m.sidebar_pin_label()}
					aria-pressed={isPinned(doc.id)}
					type="button"
				>
					{@render iconMapPin(11)}
				</button>

				<!-- Add child document -->
				{#if canWrite}
					<button
						class="action-btn doc-add-btn"
						onclick={() => onAddSubdoc(collectionId, doc.id)}
						title={m.sidebar_add_subdoc()}
						aria-label={m.sidebar_add_subdoc_to({
							name: doc.title || m.sidebar_untitled(),
						})}
						type="button"
					>
						{@render iconPlus(11)}
					</button>
				{/if}

				<!-- Kebab menu -->
				<div class="doc-menu-wrap">
					<DocDropdownMenu
						docId={doc.id}
						docTitle={doc.title}
						{canWrite}
						onAddSubdoc={canWrite ? (id) => onAddSubdoc(collectionId, id) : undefined}
						{onDuplicate}
						{onArchive}
						{onTrash}
						{onSaveAsTemplate}
						{onSendTo}
						{onMoveUp}
						{onMoveDown}
					>
						{#snippet trigger({ props })}
							<button
								{...props}
								class="action-btn"
								title={m.sidebar_more_options()}
								aria-label={m.sidebar_more_options_doc({
									name: doc.title || m.sidebar_untitled(),
								})}
								type="button"
							>
								{@render iconDots()}
							</button>
						{/snippet}
					</DocDropdownMenu>
				</div>
			</div>
		{/snippet}
	</DocContextMenu>

	<!-- Recursive children -->
	{#if isExpanded && hasChildren}
		<ul class="doc-children" role="list">
			{#each localChildren as child, i (child.id)}
				<DocTreeNode
					doc={child}
					{collectionId}
					{currentDocId}
					{canWrite}
					{expandedDocs}
					{isStarred}
					{isPinned}
					{onToggleStar}
					{onTogglePin}
					{onAddSubdoc}
					{onDuplicate}
					{onArchive}
					{onTrash}
					{onSaveAsTemplate}
					{onSendTo}
					onMoveUp={i > 0 ? () => moveChild(i, 'up') : null}
					onMoveDown={i < localChildren.length - 1 ? () => moveChild(i, 'down') : null}
					ancestorIds={[...ancestorIds, doc.id]}
					isLastSibling={i === localChildren.length - 1}
				/>
			{/each}
		</ul>
	{/if}
</li>

<style>
	.doc-item {
		margin: 1px 0;
		position: relative;
	}

	/* ── DnD States ── */

	/* Dim the item while being dragged */
	.doc-item--dragging {
		opacity: 0.45;
	}

	/*
	 * Drop indicators painted by the tree-item hitbox `Instruction`.
	 *
	 * Layout note: bits-ui's ContextMenu Trigger (with the `child` snippet)
	 * renders our `.doc-row` directly under the `.doc-item <li>` — no wrapper
	 * element is added. Earlier selectors went through `> :first-child > .doc-row`
	 * which never matched, so indicators silently never showed. Selectors are
	 * now flat and `:global(.doc-row)` survives any class-name rewriting that
	 * bits-ui or future trigger forwarding might do.
	 *
	 * Notion-style look:
	 *   - 3px accent line spanning the row width with rounded ends + halo
	 *   - reparent: bottom line is indented by the *target depth* so the user
	 *     visually sees the doc popping up a level instead of sliding to the
	 *     adjacent sibling slot
	 *   - make-child: tinted row with bold outline (= "into" target)
	 *   - instruction-blocked: red tint + not-allowed cursor (cycle / illegal)
	 */

	.doc-item[data-instruction] {
		--ind-color: var(--color-accent, #3b82f6);
		--ind-thickness: 3px;
		--ind-inset-x: 4px;
	}

	.doc-item[data-instruction='reorder-above'] > :global(.doc-row)::before {
		content: '';
		position: absolute;
		left: var(--ind-inset-x);
		right: var(--ind-inset-x);
		top: -2px;
		height: var(--ind-thickness);
		background: var(--ind-color);
		border-radius: var(--ind-thickness);
		pointer-events: none;
		box-shadow: 0 0 0 1px color-mix(in srgb, var(--ind-color) 30%, transparent);
	}

	.doc-item[data-instruction='reorder-below'] > :global(.doc-row)::after,
	.doc-item[data-instruction='reparent'] > :global(.doc-row)::after {
		content: '';
		position: absolute;
		left: var(--ind-inset-x);
		right: var(--ind-inset-x);
		bottom: -2px;
		height: var(--ind-thickness);
		background: var(--ind-color);
		border-radius: var(--ind-thickness);
		pointer-events: none;
		box-shadow: 0 0 0 1px color-mix(in srgb, var(--ind-color) 30%, transparent);
	}

	/* indentPerLevel here MUST match the value passed to attachInstruction (16px) */
	.doc-item[data-instruction='reparent'] > :global(.doc-row)::after {
		left: calc(var(--ind-inset-x) + var(--reparent-target-level, 0) * 16px);
	}

	.doc-item[data-instruction='make-child'] > :global(.doc-row) {
		background: color-mix(in srgb, var(--ind-color) 14%, transparent);
		outline: 2px solid color-mix(in srgb, var(--ind-color) 55%, transparent);
		border-radius: 6px;
	}

	.doc-item[data-instruction='instruction-blocked'] {
		--ind-color: var(--color-error, #ef4444);
	}

	.doc-item[data-instruction='instruction-blocked'] > :global(.doc-row) {
		background: color-mix(in srgb, var(--ind-color) 10%, transparent);
		outline: 2px solid color-mix(in srgb, var(--ind-color) 50%, transparent);
		border-radius: 6px;
		cursor: not-allowed;
	}

	/* ── Drag Handle ── */

	.drag-handle {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 14px;
		height: 22px;
		color: var(--color-text-tertiary);
		cursor: grab;
		/*
		 * Always slightly visible (was opacity:0 hover-only). The hover-only
		 * variant made the drag affordance invisible on touch surfaces and
		 * unnoticeable on Desktop until the user happened to mouse over the
		 * exact 14px column — feedback was that the drag handle "had been
		 * removed". Subtle baseline opacity keeps it discoverable without
		 * adding visual noise; full opacity on hover/focus signals "ready".
		 */
		opacity: 0.4;
		transition: opacity 0.1s;
		border-radius: 3px;
		/* touch-action: none stops mobile browsers from scrolling when grabbing the handle. */
		touch-action: none;
	}

	.drag-handle:active {
		cursor: grabbing;
	}

	.doc-row:hover .drag-handle,
	.doc-row:focus-within .drag-handle {
		opacity: 1;
	}

	/* Minimal 2 px gutter for leaf documents — large enough to keep titles
	   from butting against the drag handle, small enough that the row no
	   longer reads as "indented one extra level" relative to its parent
	   siblings. (Was 16 px to mirror `.expand-toggle`, but that visually
	   double-indented leaves on the same hierarchy level.) */
	.expand-spacer {
		flex-shrink: 0;
		width: 2px;
		height: 16px;
	}

	/* ── Doc row ── */

	.doc-row {
		position: relative;
		display: flex;
		align-items: center;
		height: 30px;
		margin: 0 4px;
		border-radius: 6px;
		transition: background 0.1s;
	}

	.doc-row:hover {
		background: var(--color-sidebar-item-hover);
	}

	/* ── Expand toggle ── */

	.expand-toggle {
		flex-shrink: 0;
		width: 16px;
		height: 16px;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.expand-toggle {
		border: none;
		background: transparent;
		color: var(--color-text-tertiary);
		cursor: pointer;
		padding: 0;
		border-radius: 3px;
		transition:
			color 0.1s,
			transform 0.15s ease;
		transform: rotate(0deg);
	}

	.expand-toggle:hover {
		color: var(--color-text);
	}

	.expand-toggle.expanded {
		transform: rotate(90deg);
	}

	/* ── Nav link ── */

	.doc-link {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 100%;
		padding: 0 4px;
		text-decoration: none;
		color: var(--color-sidebar-text);
		border-radius: 6px;
		min-width: 0;
		font-size: 13px;
		transition: color 0.1s;
	}

	.doc-link:hover {
		color: var(--color-text);
	}

	.doc-link.active {
		background: var(--color-accent-subtle);
		color: var(--color-accent);
	}

	.doc-icon {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 14px;
		height: 14px;
		font-size: 13px;
		line-height: 1;
	}

	.doc-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* ── Action buttons (hover-reveal) ── */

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

	.action-btn[data-state='open'] {
		background: var(--color-sidebar-item-hover);
		color: var(--color-text);
		opacity: 1 !important;
		pointer-events: auto !important;
	}

	/* Star button. The star follows the tag-favorite pattern: starred
	   docs always show a filled amber star (so the user can scan the
	   sidebar for favorites without hovering); non-starred docs reveal a
	   subtle outline-only affordance on hover. We keep pointer-events
	   even when transparent so the click target stays predictable. */
	.doc-star-btn {
		opacity: 0;
		transition:
			opacity 0.1s,
			background 0.1s,
			color 0.1s;
		margin-right: 2px;
		flex-shrink: 0;
		color: var(--color-text-tertiary);
	}

	.doc-row:hover .doc-star-btn,
	.doc-row:focus-within .doc-star-btn,
	.doc-row:has([data-state='open']) .doc-star-btn {
		opacity: 0.55;
	}

	.doc-star-btn.starred {
		opacity: 1;
		color: var(--color-warning, #f59e0b);
	}

	.doc-star-btn:hover {
		opacity: 1 !important;
		color: var(--color-warning, #f59e0b) !important;
	}

	/* Pin button */
	.doc-pin-btn {
		opacity: 0;
		pointer-events: none;
		transition:
			opacity 0.1s,
			background 0.1s,
			color 0.1s;
		flex-shrink: 0;
	}

	.doc-row:hover .doc-pin-btn,
	.doc-row:focus-within .doc-pin-btn,
	.doc-row:has([data-state='open']) .doc-pin-btn,
	.doc-pin-btn.pinned {
		opacity: 1;
		pointer-events: auto;
	}

	.doc-pin-btn.pinned {
		color: var(--color-accent);
	}

	.doc-pin-btn:hover {
		color: var(--color-accent) !important;
	}

	/* Add subdoc button */
	.doc-add-btn {
		opacity: 0;
		pointer-events: none;
		transition:
			opacity 0.1s,
			background 0.1s,
			color 0.1s;
		margin-right: 4px;
	}

	.doc-row:hover .doc-add-btn,
	.doc-row:focus-within .doc-add-btn,
	.doc-row:has([data-state='open']) .doc-add-btn {
		opacity: 1;
		pointer-events: auto;
	}

	/* Menu wrapper */
	.doc-menu-wrap {
		position: relative;
		flex-shrink: 0;
		padding-right: 4px;
	}

	/* ── Children list (recursive indent + guide line) ── */

	.doc-children {
		list-style: none;
		margin: 1px 0 1px 16px;
		padding: 0;
		border-left: 1.5px solid var(--color-border);
	}
</style>
