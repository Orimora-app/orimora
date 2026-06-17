<script lang="ts">
	/**
	 * Visual, clickable hint for the existing command palette (`Cmd+K`
	 * on Mac / `Ctrl+K` elsewhere). Sits next to the notification bell
	 * in the topbar.
	 *
	 * The palette itself is `src/lib/components/ui/CommandPalette.svelte`
	 * — this component does **not** open or implement it. It just calls
	 * back to the layout, which already owns `paletteOpen` state and the
	 * keyboard binding. Single source of truth stays in the layout.
	 *
	 * Hidden on mobile (< 768px) because the keyboard shortcut isn't
	 * usable on touch devices and there are other entry points (search
	 * bar in the topbar, sidebar nav).
	 */
	import { modKeyLabel, formatShortcut } from '$lib/utils/platform';
	import * as m from '$lib/paraglide/messages.js';

	interface Props {
		onclick: () => void;
	}

	let { onclick }: Props = $props();

	const tooltip = $derived(m.cmd_palette_hint_tooltip({ shortcut: formatShortcut('mod', 'k') }));
</script>

<button
	type="button"
	class="cmd-hint"
	{onclick}
	aria-label={m.cmd_palette_hint_label()}
	title={tooltip}
>
	<kbd>{modKeyLabel}</kbd><kbd>K</kbd>
</button>

<style>
	.cmd-hint {
		display: none;
		align-items: center;
		gap: 1px;
		padding: 4px 6px;
		min-height: 28px;
		background: transparent;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: 6px;
		cursor: pointer;
		color: var(--color-text-tertiary, #6b7280);
		font-family: inherit;
		font-size: 11px;
		line-height: 1;
		transition:
			background 0.15s,
			border-color 0.15s,
			color 0.15s;
	}

	@media (min-width: 768px) {
		.cmd-hint {
			display: inline-flex;
		}
	}

	.cmd-hint:hover {
		background: color-mix(in srgb, var(--color-accent) 8%, transparent);
		border-color: color-mix(in srgb, var(--color-accent) 30%, var(--color-border, #e5e7eb));
		color: var(--color-text, #1a1a1a);
	}

	.cmd-hint:focus-visible {
		outline: 2px solid var(--color-accent, #2563eb);
		outline-offset: 2px;
	}

	.cmd-hint kbd {
		font-family: inherit;
		font-size: 11px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		padding: 0 3px;
		background: transparent;
		border: 0;
		color: inherit;
	}
</style>
