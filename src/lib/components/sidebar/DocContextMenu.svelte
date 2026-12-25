<script lang="ts">
	/**
	 * Right-click + Shift+F10 context menu for sidebar document rows.
	 *
	 * Items come from `buildDocumentMenuItems` (single source of truth, shared
	 * with `DocDropdownMenu` for the kebab button). Trigger uses the `child`
	 * snippet so the existing row markup stays the trigger element with no DOM
	 * wrapper added.
	 */
	import { ContextMenu } from 'bits-ui';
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

<ContextMenu.Root>
	<ContextMenu.Trigger>
		{#snippet child({ props })}
			{@render trigger({ props })}
		{/snippet}
	</ContextMenu.Trigger>

	<ContextMenu.Portal>
		<ContextMenu.Content class="ctx-menu" aria-label={m.sidebar_doc_options()}>
			{#each items as item (item.id)}
				{#if item.type === 'separator'}
					<ContextMenu.Separator class="ctx-menu__separator" />
				{:else}
					<ContextMenu.Item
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
					</ContextMenu.Item>
				{/if}
			{/each}
		</ContextMenu.Content>
	</ContextMenu.Portal>
</ContextMenu.Root>
