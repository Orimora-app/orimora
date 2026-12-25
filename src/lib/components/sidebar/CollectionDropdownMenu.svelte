<script lang="ts">
	/**
	 * Kebab-button dropdown menu for sidebar collection rows.
	 *
	 * Replaces the previous inline `.collection-menu` markup. Same items as
	 * `CollectionContextMenu` (right-click) via shared `buildCollectionMenuItems`.
	 */
	import { DropdownMenu } from 'bits-ui';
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

<DropdownMenu.Root>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			{@render trigger({ props })}
		{/snippet}
	</DropdownMenu.Trigger>

	<DropdownMenu.Portal>
		<DropdownMenu.Content
			class="ctx-menu"
			aria-label={m.sidebar_collection_options()}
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
							<MenuIcon name={item.icon} size={14} />
						{/if}
						{item.label}
					</DropdownMenu.Item>
				{/if}
			{/each}
		</DropdownMenu.Content>
	</DropdownMenu.Portal>
</DropdownMenu.Root>
