<script lang="ts">
	/**
	 * Kebab-button dropdown menu for sidebar document rows.
	 *
	 * Replaces the previous inline `docContextMenu` snippet. Same items as
	 * `DocContextMenu` (right-click) via the shared `buildDocumentMenuItems`
	 * builder. Bits UI provides keyboard nav (ArrowUp/Down/Home/End/Esc),
	 * focus trap, focus-restore to trigger, and viewport-collision handling
	 * via Floating UI.
	 */
	import { DropdownMenu } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { buildDocumentMenuItems, type DocumentMenuActions } from './buildDocumentMenuItems';
	import MenuIcon from './MenuIcon.svelte';

	interface TriggerArgs {
		props: Record<string, unknown>;
	}

	interface Props extends DocumentMenuActions {
		docId: string;
		docTitle: string | null;
		trigger: Snippet<[TriggerArgs]>;
	}

	let {
		docId,
		docTitle,
		canWrite,
		onDuplicate,
		onArchive,
		onTrash,
		onSaveAsTemplate,
		onSendTo,
		onMoveUp,
		onMoveDown,
		onAddSubdoc,
		marks,
		trigger,
	}: Props = $props();

	const items = $derived(
		buildDocumentMenuItems(
			{ id: docId, title: docTitle },
			{
				canWrite,
				onAddSubdoc,
				onDuplicate,
				onArchive,
				onTrash,
				onSaveAsTemplate,
				onSendTo,
				onMoveUp,
				onMoveDown,
				marks,
			}
		)
	);
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			{@render trigger({ props })}
		{/snippet}
	</DropdownMenu.Trigger>

	<DropdownMenu.Portal>
		<DropdownMenu.Content
			class="ctx-menu"
			aria-label={m.sidebar_doc_options()}
			align="end"
			sideOffset={4}
		>
			{#each items as item (item.id)}
				{#if item.type === 'separator'}
					<DropdownMenu.Separator class="ctx-menu__separator" />
				{:else}
					<DropdownMenu.Item
						class="ctx-menu__item {item.destructive ? 'ctx-menu__item--danger' : ''}"
						disabled={item.disabled}
						data-testid={item.testid}
						onSelect={() => {
							void item.onSelect();
						}}
					>
						{#if item.icon}
							<MenuIcon name={item.icon} />
						{/if}
						{item.label}
					</DropdownMenu.Item>
				{/if}
			{/each}
		</DropdownMenu.Content>
	</DropdownMenu.Portal>
</DropdownMenu.Root>
