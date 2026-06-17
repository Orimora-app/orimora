<script lang="ts">
	import type { Snippet } from 'svelte';
	import { browser } from '$app/environment';
	import { onMount } from 'svelte';
	import * as m from '$lib/paraglide/messages.js';

	interface Props {
		open: boolean;
		onclose: () => void;
		/** Rendered inside the panel header, right of the title area */
		tabs?: Snippet;
		/** Main panel content */
		children: Snippet;
	}

	let { open, onclose, tabs, children }: Props = $props();

	let asideEl = $state<HTMLElement | null>(null);

	const WIDTH_STORAGE_KEY = 'doc-side-panel-width';
	const MIN_WIDTH = 260;
	const MAX_WIDTH = 720;
	const DEFAULT_WIDTH = 320;

	function readStoredWidth(): number {
		if (!browser) return DEFAULT_WIDTH;
		const raw = localStorage.getItem(WIDTH_STORAGE_KEY);
		if (!raw) return DEFAULT_WIDTH;
		const n = Number.parseInt(raw, 10);
		if (!Number.isFinite(n)) return DEFAULT_WIDTH;
		return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, n));
	}

	let width = $state(DEFAULT_WIDTH);
	let isResizing = $state(false);

	onMount(() => {
		width = readStoredWidth();
	});

	$effect(() => {
		if (open || !asideEl || typeof document === 'undefined') return;
		const active = document.activeElement;
		if (active instanceof Node && asideEl.contains(active)) {
			(active as HTMLElement).blur();
		}
	});

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && open) {
			e.stopPropagation();
			onclose();
		}
	}

	/** Drag-Resize: Panel ist rechts angepinnt → neue Breite = viewport-right - pointerX. */
	function startResize(e: PointerEvent) {
		if (!browser) return;
		// Touch-Geräte auf Mobile: Panel ist Vollbild-Overlay, Resize wäre sinnlos.
		// Wir deaktivieren Resize komplett auf schmalen Viewports.
		if (window.matchMedia('(max-width: 1023px)').matches) return;

		e.preventDefault();
		isResizing = true;
		document.body.style.cursor = 'ew-resize';
		document.body.style.userSelect = 'none';

		const onMove = (ev: PointerEvent) => {
			const next = window.innerWidth - ev.clientX;
			width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, next));
		};
		const onUp = () => {
			isResizing = false;
			document.body.style.cursor = '';
			document.body.style.userSelect = '';
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onUp);
			try {
				localStorage.setItem(WIDTH_STORAGE_KEY, String(Math.round(width)));
			} catch {
				// quota/disabled storage: harmlos, Standardbreite beim nächsten Mal.
			}
		};

		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onUp);
	}

	/** Tastatur-Resize für Screenreader-Nutzer: Pfeile verschieben in 16-px-Schritten. */
	function handleHandleKeydown(e: KeyboardEvent) {
		const step = e.shiftKey ? 48 : 16;
		let delta = 0;
		if (e.key === 'ArrowLeft') delta = step;
		else if (e.key === 'ArrowRight') delta = -step;
		else if (e.key === 'Home') {
			e.preventDefault();
			width = MAX_WIDTH;
			persistWidth();
			return;
		} else if (e.key === 'End') {
			e.preventDefault();
			width = MIN_WIDTH;
			persistWidth();
			return;
		} else {
			return;
		}
		e.preventDefault();
		width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width + delta));
		persistWidth();
	}

	function persistWidth() {
		if (!browser) return;
		try {
			localStorage.setItem(WIDTH_STORAGE_KEY, String(Math.round(width)));
		} catch {
			// ignore
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- Backdrop (mobile only, via CSS) -->
{#if open}
	<div class="side-panel-backdrop" role="presentation" onclick={onclose}></div>
{/if}

<aside
	bind:this={asideEl}
	class="side-panel"
	class:side-panel--open={open}
	class:side-panel--resizing={isResizing}
	style:--panel-width="{width}px"
	inert={!open}
	aria-label={m.ui_doc_panel_aria()}
>
	<!-- Resize-Handle: nur Desktop (via CSS ausgeblendet <1024px). role="separator"
		 + tabindex ist das WAI-ARIA-Pattern für fokussierbare Resize-Griffe,
		 Svelte markiert das fälschlich als nicht-interaktiv. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="side-panel__resize-handle"
		role="separator"
		aria-orientation="vertical"
		aria-label={m.ui_doc_panel_resize_aria()}
		aria-valuenow={width}
		aria-valuemin={MIN_WIDTH}
		aria-valuemax={MAX_WIDTH}
		tabindex={open ? 0 : -1}
		onpointerdown={startResize}
		onkeydown={handleHandleKeydown}
	></div>

	<div class="side-panel__header">
		{#if tabs}
			<div class="side-panel__tabs" role="tablist">
				{@render tabs()}
			</div>
		{/if}
		<button
			class="side-panel__close"
			onclick={onclose}
			aria-label={m.ui_close_panel_aria()}
			type="button"
		>
			<svg
				width="16"
				height="16"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				aria-hidden="true"
			>
				<line x1="18" y1="6" x2="6" y2="18" />
				<line x1="6" y1="6" x2="18" y2="18" />
			</svg>
		</button>
	</div>

	<div class="side-panel__body">
		{@render children()}
	</div>
</aside>

<style>
	.side-panel-backdrop {
		display: none;
	}

	.side-panel {
		position: fixed;
		top: 0;
		right: 0;
		bottom: 0;
		width: var(--panel-width, 320px);
		background: var(--color-surface, var(--bg-surface, #fff));
		border-left: 1px solid var(--color-border, var(--border, #e5e7eb));
		box-shadow: var(--shadow-md, -4px 0 16px rgba(0, 0, 0, 0.06));
		display: flex;
		flex-direction: column;
		transform: translateX(100%);
		transition: transform 0.22s cubic-bezier(0.4, 0, 0.2, 1);
		z-index: 200;
	}

	/* Während des Drags keine Transform-Transition, sonst ruckelt das Resizing. */
	.side-panel--resizing {
		transition: none;
	}

	.side-panel--open {
		transform: translateX(0);
	}

	.side-panel__resize-handle {
		position: absolute;
		top: 0;
		left: -3px;
		width: 6px;
		height: 100%;
		cursor: ew-resize;
		background: transparent;
		z-index: 1;
		touch-action: none;
		transition: background 0.15s;
	}

	.side-panel__resize-handle:hover,
	.side-panel__resize-handle:focus-visible {
		background: color-mix(in srgb, var(--color-accent, #3b82f6) 35%, transparent);
		outline: none;
	}

	.side-panel__header {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		gap: var(--space-2, 8px);
		padding: var(--space-2, 8px) var(--space-3, 12px) var(--space-2, 8px) var(--space-4, 16px);
		border-bottom: 1px solid var(--color-border, var(--border, #e5e7eb));
		flex-shrink: 0;
	}

	.side-panel__tabs {
		display: flex;
		align-items: center;
		gap: 2px;
		min-width: 0;
		overflow-x: auto;
		overflow-y: hidden;
		-webkit-overflow-scrolling: touch;
		scrollbar-width: thin;
		scrollbar-color: var(--color-border, #e8ebed) transparent;
	}

	.side-panel__tabs::-webkit-scrollbar {
		height: 4px;
	}

	.side-panel__close {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		width: 44px;
		height: 44px;
		margin: calc(var(--space-1, 4px) * -1) 0;
		border: none;
		border-radius: var(--radius-md, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text-secondary, var(--text-secondary, #6b7280));
		cursor: pointer;
		flex-shrink: 0;
		position: relative;
		z-index: 2;
		box-shadow: -10px 0 12px -4px var(--color-surface, #fff);
		transition:
			background var(--transition-fast, 0.1s),
			color var(--transition-fast, 0.1s);
	}

	.side-panel__close:hover {
		background: var(--color-bg-secondary, var(--bg-hover, rgba(0, 0, 0, 0.06)));
		color: var(--color-text, var(--text-primary, #1a1a1a));
	}

	.side-panel__body {
		flex: 1;
		overflow-y: auto;
		overflow-x: hidden;
		scrollbar-width: thin;
		scrollbar-color: var(--color-border, var(--border, #e5e7eb)) transparent;
	}

	/* ── Mobile: full-screen overlay, kein Resize ── */
	@media (max-width: 1023px) {
		.side-panel-backdrop {
			display: block;
			position: fixed;
			inset: 0;
			background: rgba(0, 0, 0, 0.4);
			z-index: 199;
		}

		.side-panel {
			width: min(320px, 90vw);
		}

		.side-panel__resize-handle {
			display: none;
		}
	}
</style>
