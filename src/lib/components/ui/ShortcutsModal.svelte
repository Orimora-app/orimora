<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import Modal from '#lib/components/ui/Modal.svelte';
	import { formatShortcut } from '#lib/utils/platform.ts';

	interface Props {
		open: boolean;
		onclose: () => void;
	}

	let { open, onclose }: Props = $props();

	const MODAL_MAX_WIDTH = 480;

	const groups = [
		{
			id: 'global',
			title: m.shortcuts_group_global(),
			items: [
				{ id: 'palette', label: m.shortcuts_palette(), keys: formatShortcut('mod', 'k') },
				{ id: 'search', label: m.shortcuts_search(), keys: '/' },
				{ id: 'new', label: m.shortcuts_new_document(), keys: 'N' },
			],
		},
		{
			id: 'document',
			title: m.shortcuts_group_document(),
			items: [
				{ id: 'edit', label: m.shortcuts_toggle_edit(), keys: 'E' },
				{ id: 'save', label: m.shortcuts_save(), keys: formatShortcut('mod', 's') },
				{
					id: 'ai',
					label: m.shortcuts_ai_panel(),
					keys: formatShortcut('mod', 'shift', 'k'),
				},
			],
		},
		{
			id: 'editor',
			title: m.shortcuts_group_editor(),
			items: [
				{ id: 'bold', label: m.shortcuts_bold(), keys: formatShortcut('mod', 'b') },
				{ id: 'italic', label: m.shortcuts_italic(), keys: formatShortcut('mod', 'i') },
				{ id: 'undo', label: m.shortcuts_undo(), keys: formatShortcut('mod', 'z') },
				{
					id: 'redo',
					label: m.shortcuts_redo(),
					keys: formatShortcut('mod', 'shift', 'z'),
				},
				{
					id: 'move',
					label: m.shortcuts_move_block(),
					keys: formatShortcut('alt', 'shift', '↑/↓'),
				},
			],
		},
	];
</script>

<Modal {open} title={m.nav_keyboard_shortcuts()} {onclose} maxWidth={MODAL_MAX_WIDTH}>
	<div class="shortcuts">
		{#each groups as group (group.id)}
			<section class="shortcuts__group">
				<h3 class="shortcuts__heading">{group.title}</h3>
				<dl class="shortcuts__list">
					{#each group.items as item (item.id)}
						<div class="shortcuts__row">
							<dt>{item.label}</dt>
							<dd><kbd>{item.keys}</kbd></dd>
						</div>
					{/each}
				</dl>
			</section>
		{/each}
		<p class="shortcuts__hint">{m.shortcuts_single_key_hint()}</p>
	</div>
</Modal>

<style>
	.shortcuts {
		max-height: 60dvh;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}

	.shortcuts__heading {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xs);
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-tertiary);
	}

	.shortcuts__list {
		margin: 0;
	}

	.shortcuts__row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding-block: var(--space-2);
		border-block-end: 1px solid var(--color-border);
		font-size: var(--text-sm);
	}

	.shortcuts__row:last-child {
		border-block-end: none;
	}

	.shortcuts__row dd {
		margin: 0;
		flex-shrink: 0;
	}

	kbd {
		padding: 2px var(--space-2);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: var(--color-bg-secondary);
		color: var(--color-text-secondary);
		font-family: inherit;
		font-size: var(--text-xs);
		white-space: nowrap;
	}

	.shortcuts__hint {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}
</style>
