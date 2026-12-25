<script lang="ts">
	/**
	 * Right-click + Shift+F10 context menu for sidebar collection rows.
	 *
	 * Items come from `buildCollectionMenuItems` (single source of truth, shared
	 * with `CollectionDropdownMenu` for the kebab button).
	 */
	import { ContextMenu } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import {
		buildCollectionMenuItems,
		type CollectionMenuActions,
	} from './buildCollectionMenuItems';
	import MenuIcon from './MenuIcon.svelte';

	interface TriggerArgs {
		props: Record<string, unknown>;
	}

	interface Props extends CollectionMenuActions {
		collectionId: string;
		collectionName: string;
		maintenanceExempt?: boolean;
		trigger: Snippet<[TriggerArgs]>;
	}

	let {
		collectionId,
		collectionName,
		maintenanceExempt = false,
		canWrite,
		importLoading,
		onArchive,
		onDelete,
		onImport,
		onRename,
		onManageAccess,
		onShareFolder,
		onNewDocument,
		onSetMaintenanceExempt,
		trigger,
	}: Props = $props();

	const items = $derived(
		buildCollectionMenuItems(
			{ id: collectionId, name: collectionName, maintenanceExempt },
			{
				canWrite,
				importLoading,
				onArchive,
				onDelete,
				onImport,
				onRename,
				onManageAccess,
				onShareFolder,
				onNewDocument,
				onSetMaintenanceExempt,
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
		<ContextMenu.Content class="ctx-menu" aria-label={m.sidebar_collection_options()}>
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
							<MenuIcon name={item.icon} size={14} />
						{/if}
						{item.label}
					</ContextMenu.Item>
				{/if}
			{/each}
		</ContextMenu.Content>
	</ContextMenu.Portal>
</ContextMenu.Root>
