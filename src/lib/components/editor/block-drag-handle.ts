import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import {
	draggable,
	dropTargetForElements,
	monitorForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { autoScrollForElements } from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element';
import { moveBlockToIndex } from './block-move';

/**
 * Block drag handle (Option 3 — see audit/2026-06-20-editor-block-drag-design.md).
 *
 * A thin grip that appears at the left edge of the hovered TOP-LEVEL block; the
 * drop dispatches the same `moveBlockToIndex` transaction the keyboard path uses.
 * Built on @atlaskit/pragmatic-drag-and-drop (the engine already used by the
 * sidebar tree) — NOT on a forked TipTap extension, and with NO coupling to the
 * collab stack.
 *
 * SCOPE (v1): desktop pointer + the always-available keyboard move
 * (Alt-Shift-↑/↓, see block-move.ts). The handle is hover-revealed, so it does
 * not appear on touch (no hover) — touch reveal is a follow-up. pragmatic-dnd is
 * native-DnD based: mouse + iOS long-press work; Android touch is unverified.
 */

const BLOCK_DRAG_KIND = 'orimora.editor-block';
const HANDLE_STYLE_ID = 'orimora-block-drag-handle-style';

interface BlockDragData {
	kind: typeof BLOCK_DRAG_KIND;
	/** Document position immediately before the dragged top-level block. */
	fromPos: number;
	[key: string]: unknown;
}

function isBlockDragData(data: unknown): data is BlockDragData {
	return (
		!!data &&
		typeof data === 'object' &&
		(data as Record<string, unknown>).kind === BLOCK_DRAG_KIND &&
		typeof (data as Record<string, unknown>).fromPos === 'number'
	);
}

/** Inject the handle stylesheet once (the element lives on document.body, so it
 * cannot use Svelte scoped styles). */
function ensureStyles(): void {
	if (document.getElementById(HANDLE_STYLE_ID)) return;
	const style = document.createElement('style');
	style.id = HANDLE_STYLE_ID;
	style.textContent = `
.orimora-block-drag-handle {
	position: fixed;
	z-index: 40;
	display: none;
	align-items: center;
	justify-content: center;
	width: 22px;
	height: 24px;
	margin: 0;
	padding: 0;
	border: none;
	border-radius: var(--radius-sm, 4px);
	background: transparent;
	color: var(--color-text-secondary, #6b7280);
	cursor: grab;
	opacity: 0.65;
	transition: opacity 120ms ease, background 120ms ease;
	-webkit-user-select: none;
	user-select: none;
	touch-action: none;
}
.orimora-block-drag-handle:hover { opacity: 1; background: var(--color-surface-hover, rgba(0,0,0,0.06)); }
.orimora-block-drag-handle.is-dragging { cursor: grabbing; opacity: 1; }
.orimora-block-drag-handle svg { width: 16px; height: 16px; pointer-events: none; }
`;
	document.head.appendChild(style);
}

/** Nearest ancestor that actually scrolls (computed overflow auto/scroll). Returns
 * null when the page scrolls on the window — auto-scroll is then simply skipped
 * (attaching it to a non-scrollable element only logs a warning and does nothing). */
function findScrollContainer(start: HTMLElement): HTMLElement | null {
	let el: HTMLElement | null = start.parentElement;
	while (el && el !== document.body && el !== document.documentElement) {
		const { overflowY, overflowX } = getComputedStyle(el);
		const scrollableY =
			overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
		const scrollableX =
			overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay';
		if (scrollableY || scrollableX) return el;
		el = el.parentElement;
	}
	return null;
}

/**
 * Insert index for a drop at `clientY` — walks the top-level block geometry and
 * returns the slot before the first block whose vertical midpoint is below the
 * pointer (0 = above all, childCount = below all). Robust where posAtCoords fails
 * (padding/gutter/below the last block). Returns null for an empty doc.
 */
function dropTargetIndex(view: EditorView, clientY: number): number | null {
	const doc = view.state.doc;
	const n = doc.childCount;
	if (n === 0) return null;
	let pos = 0;
	for (let i = 0; i < n; i++) {
		const beforePos = pos;
		pos += doc.child(i).nodeSize;
		let dom: Node | null = null;
		try {
			dom = view.nodeDOM(beforePos);
		} catch {
			dom = null;
		}
		if (!(dom instanceof HTMLElement)) continue;
		const rect = dom.getBoundingClientRect();
		if (clientY < rect.top + rect.height / 2) return i;
	}
	return n; // below every block → append at the end
}

/** Resolve the top-level block (depth-1) under a viewport point. */
function topLevelBlockAt(
	view: EditorView,
	clientX: number,
	clientY: number
): { beforePos: number; index: number; dom: HTMLElement } | null {
	const found = view.posAtCoords({ left: clientX, top: clientY });
	if (!found) return null;
	const $pos = view.state.doc.resolve(found.pos);
	if ($pos.depth < 1) return null;
	const beforePos = $pos.before(1);
	const dom = view.nodeDOM(beforePos);
	if (!(dom instanceof HTMLElement)) return null;
	return { beforePos, index: $pos.index(0), dom };
}

function createHandleView(view: EditorView) {
	ensureStyles();

	const handle = document.createElement('div');
	handle.className = 'orimora-block-drag-handle';
	handle.setAttribute('role', 'button');
	handle.setAttribute('aria-label', 'Move block — drag, or Alt+Shift+Arrow');
	handle.title = 'Drag to move · Alt+Shift+↑/↓';
	handle.innerHTML =
		'<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>';
	document.body.appendChild(handle);

	// The grip is ANCHORED to the cursor block: as long as the selection sits in a
	// top-level block, the grip stays on that block — works for touch (tapping sets
	// the cursor) and never vanishes mid-grab. Hover is layered on top: it moves the
	// grip to the hovered block, and when the pointer leaves, it falls back to the
	// cursor block instead of disappearing.
	let cursorBeforePos = -1; // top-level block holding the selection (-1 = none)
	let hoverBeforePos = -1; // top-level block under the pointer (-1 = none)
	let dragging = false;

	const activePos = () => (hoverBeforePos >= 0 ? hoverBeforePos : cursorBeforePos);

	const render = () => {
		if (dragging) return;
		const pos = activePos();
		// `view.editable` flips when the user switches to reading mode after mount.
		if (pos < 0 || !view.editable) {
			handle.style.display = 'none';
			return;
		}
		let dom: Node | null = null;
		try {
			dom = view.nodeDOM(pos);
		} catch {
			dom = null; // pos went stale after a transaction — drop the grip this frame
		}
		if (!(dom instanceof HTMLElement)) {
			handle.style.display = 'none';
			return;
		}
		const rect = dom.getBoundingClientRect();
		// Hide when the anchored block is scrolled out of the viewport.
		if (rect.bottom < 0 || rect.top > window.innerHeight) {
			handle.style.display = 'none';
			return;
		}
		handle.style.display = 'flex';
		handle.style.top = `${rect.top + 2}px`;
		handle.style.left = `${rect.left - 26}px`;
	};

	const syncCursor = () => {
		const $from = view.state.selection.$from;
		cursorBeforePos = $from.depth >= 1 ? $from.before(1) : -1;
	};

	// Track the pointer on `document` (the grip lives in the left margin, OUTSIDE
	// view.dom, so view.dom events drop it in the gap). Inside the active zone —
	// the editor box extended left by the grip's reach — hover the block under the
	// pointer; outside, clear hover so the grip falls back to the cursor block.
	const HANDLE_REACH = 36;
	const onDocMouseMove = (e: MouseEvent) => {
		if (dragging) return;
		// Hovering the grip itself: hold position, don't recompute (would make it jump).
		if (e.target instanceof Node && handle.contains(e.target)) return;
		const vr = view.dom.getBoundingClientRect();
		const inZone =
			e.clientY >= vr.top &&
			e.clientY <= vr.bottom &&
			e.clientX >= vr.left - HANDLE_REACH &&
			e.clientX <= vr.right;
		if (inZone) {
			// Project X into the editor so posAtCoords still resolves a block when the
			// real pointer is out in the left margin (where the grip sits).
			const probeX = Math.max(e.clientX, vr.left + 8);
			const block = topLevelBlockAt(view, probeX, e.clientY);
			hoverBeforePos = block ? block.beforePos : -1;
		} else {
			hoverBeforePos = -1;
		}
		render();
	};

	// position:fixed grip must re-anchor as the page scrolls / resizes.
	const onScrollOrResize = () => render();

	document.addEventListener('mousemove', onDocMouseMove);
	window.addEventListener('scroll', onScrollOrResize, true);
	window.addEventListener('resize', onScrollOrResize);

	syncCursor();
	render();

	const scrollEl = findScrollContainer(view.dom);

	const cleanups = [
		draggable({
			element: handle,
			getInitialData: (): BlockDragData => ({ kind: BLOCK_DRAG_KIND, fromPos: activePos() }),
			onDragStart: () => {
				dragging = true;
				handle.classList.add('is-dragging');
			},
			onDrop: () => {
				dragging = false;
				handle.classList.remove('is-dragging');
				hoverBeforePos = -1;
				render();
			},
		}),
		dropTargetForElements({
			element: view.dom,
			canDrop: ({ source }) => isBlockDragData(source.data),
		}),
		// Only attach auto-scroll when there's a real scroll container; otherwise the
		// page scrolls on the window and attaching here would no-op + warn.
		...(scrollEl
			? [
					autoScrollForElements({
						element: scrollEl,
						canScroll: ({ source }) => isBlockDragData(source.data),
					}),
				]
			: []),
		monitorForElements({
			canMonitor: ({ source }) => isBlockDragData(source.data),
			onDrop: ({ location, source }) => {
				if (!isBlockDragData(source.data)) return;
				const input = location.current.input;
				const fromPos = source.data.fromPos;
				if (fromPos < 0 || !input) return;

				const toIndex = dropTargetIndex(view, input.clientY);
				if (toIndex === null) return;
				const fromIndex = view.state.doc.resolve(fromPos + 1).index(0);

				const tr = moveBlockToIndex(view.state, fromIndex, toIndex);
				if (tr) {
					view.dispatch(tr);
					view.focus();
				}
			},
		}),
	];

	return {
		update: () => {
			// Re-anchor to the cursor block on every transaction (typing, click, tap,
			// or a move that shifted positions).
			syncCursor();
			render();
		},
		destroy() {
			for (const c of cleanups) c();
			document.removeEventListener('mousemove', onDocMouseMove);
			window.removeEventListener('scroll', onScrollOrResize, true);
			window.removeEventListener('resize', onScrollOrResize);
			handle.remove();
		},
	};
}

export const BlockDragHandle = Extension.create({
	name: 'blockDragHandle',

	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: new PluginKey('blockDragHandle'),
				// Always mounted: ProseMirror keeps a plugin view for the editor's
				// lifetime, so skipping it for a document opened in reading mode
				// would leave no handle after switching to edit. `render` hides the
				// grip while the view is not editable.
				view: (editorView) => createHandleView(editorView),
			}),
		];
	},
});
