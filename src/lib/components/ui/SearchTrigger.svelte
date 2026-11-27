<script lang="ts">
	/**
	 * The one search entry point in the top bar. It looks like a search field
	 * but is a button: it opens the command palette, which searches documents
	 * and runs commands. The layout owns `paletteOpen` and the `Cmd+K` / `/`
	 * bindings; this component only calls back.
	 *
	 * Below 480px it collapses to the magnifier, and the shortcut badge shows
	 * from 768px up, where a keyboard is likely.
	 */
	import { modKeyLabel, formatShortcut } from '#lib/utils/platform.ts';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		onclick: () => void;
	}

	let { onclick }: Props = $props();

	const tooltip = $derived(m.cmd_palette_hint_tooltip({ shortcut: formatShortcut('mod', 'k') }));
</script>

<div role="search" class="search-landmark">
	<button
		type="button"
		class="search-trigger"
		data-tour="search"
		{onclick}
		aria-label={m.cmd_palette_hint_label()}
		aria-haspopup="dialog"
		title={tooltip}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<circle cx="11" cy="11" r="8" />
			<line x1="21" y1="21" x2="16.65" y2="16.65" />
		</svg>
		<span class="text">{m.nav_search_placeholder()}</span>
		<span class="keys" aria-hidden="true"><kbd>{modKeyLabel}</kbd><kbd>K</kbd></span>
	</button>
</div>

<style>
	/* The landmark adds no box of its own; the button stays the flex item. */
	.search-landmark {
		display: contents;
	}

	.search-trigger {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex: 1;
		max-width: 320px;
		min-height: var(--touch-target);
		padding: 0;
		background: none;
		border: none;
		color: var(--color-text-tertiary);
		font-family: inherit;
		font-size: var(--text-sm);
		text-align: start;
		cursor: pointer;
		position: relative;
		padding-inline: var(--space-2);
	}

	/* The visible field is 32px high inside a 44px touch target. */
	.search-trigger::before {
		content: '';
		position: absolute;
		inset: 6px 0;
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		transition: border-color var(--transition-fast);
	}

	.search-trigger > * {
		position: relative;
	}

	.search-trigger:hover::before {
		border-color: var(--color-border-strong);
	}

	.search-trigger:focus-visible {
		outline: none;
	}

	.search-trigger:focus-visible::before {
		border-color: var(--color-accent);
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}

	.text {
		flex: 1;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.keys {
		display: none;
		gap: 1px;
		padding: 2px 4px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		line-height: 1;
	}

	.keys kbd {
		font-family: inherit;
		font-size: 11px;
		font-weight: var(--font-weight-semibold);
		padding: 0 2px;
		background: transparent;
		border: 0;
		color: inherit;
	}

	@media (min-width: 768px) {
		.keys {
			display: inline-flex;
		}
	}

	@media (max-width: 479px) {
		.search-trigger {
			flex: 0 0 var(--touch-target);
			justify-content: center;
			padding-inline: 0;
			color: var(--color-text-secondary);
		}

		.search-trigger::before,
		.text {
			display: none;
		}

		/* The field outline is gone here, so the button carries the focus ring. */
		.search-trigger:focus-visible {
			outline: 2px solid var(--color-accent);
			outline-offset: -4px;
			border-radius: var(--radius-md);
		}
	}
</style>
