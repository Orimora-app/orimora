<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as m from '$lib/paraglide/messages.js';

	interface Props {
		open: boolean;
		onclose: () => void;
		/** Current width (px) — drives the resize handle's aria-valuenow. The actual
		 * column width is owned by the page's .doc-shell grid (--doc-panel-width). */
		width: number;
		resizeMin: number;
		resizeMax: number;
		/** True while a pointer-drag resize is in progress. */
		resizing: boolean;
		onResizeStart: (e: PointerEvent) => void;
		onResizeKey: (e: KeyboardEvent) => void;
		/** Rendered inside the panel header, right of the title area. */
		tabs?: Snippet;
		/** Main panel content. */
		children: Snippet;
	}

	let {
		open,
		onclose,
		width,
		resizeMin,
		resizeMax,
		resizing,
		onResizeStart,
		onResizeKey,
		tabs,
		children,
	}: Props = $props();

	let asideEl = $state<HTMLElement | null>(null);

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
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- Backdrop (mobile drawer only, via CSS) -->
{#if open}
	<div class="side-panel-backdrop" role="presentation" onclick={onclose}></div>
{/if}

<aside
	bind:this={asideEl}
	class="side-panel"
	class:side-panel--open={open}
	class:side-panel--resizing={resizing}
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
		aria-valuemin={resizeMin}
		aria-valuemax={resizeMax}
		tabindex={open ? 0 : -1}
		onpointerdown={onResizeStart}
		onkeydown={onResizeKey}
	></div>

	<div class="side-panel__header">
		{#if tabs}
			<div class="side-panel__tabs" role="tablist" aria-label={m.ui_doc_panel_tabs_aria()}>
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

	/* Desktop: the panel is a sticky grid column. Its width is owned by the page's
	   .doc-shell grid (the column track); the panel fills it (width: 100%) and
	   stays put while the document column scrolls. */
	.side-panel {
		position: sticky;
		top: 0;
		align-self: start;
		height: calc(100dvh - var(--topbar-height, 0px));
		width: 100%;
		min-width: 0;
		background: var(--color-surface, var(--bg-surface, #fff));
		border-left: 1px solid var(--color-border, var(--border, #e5e7eb));
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	/* When closed the grid column collapses to 0; hide the seam line. */
	.side-panel:not(.side-panel--open) {
		border-left-color: transparent;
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
		/* Container for the tab labels: icon-only when narrow, +label when wide. */
		container-type: inline-size;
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

	/* ── Mobile: full-height fixed drawer + backdrop, no resize ── */
	@media (max-width: 1023px) {
		.side-panel-backdrop {
			display: block;
			position: fixed;
			inset: 0;
			background: rgba(0, 0, 0, 0.4);
			z-index: 199;
		}

		.side-panel {
			position: fixed;
			top: 0;
			right: 0;
			bottom: 0;
			height: auto;
			width: min(320px, 90vw);
			border-left: 1px solid var(--color-border, var(--border, #e5e7eb));
			box-shadow: var(--shadow-md, -4px 0 16px rgba(0, 0, 0, 0.06));
			transform: translateX(100%);
			transition: transform 0.22s cubic-bezier(0.4, 0, 0.2, 1);
			z-index: 200;
		}

		.side-panel--open {
			transform: translateX(0);
		}

		/* No transform transition mid-drag (mobile has no resize, but keep parity). */
		.side-panel--resizing {
			transition: none;
		}

		.side-panel__resize-handle {
			display: none;
		}
	}
</style>
