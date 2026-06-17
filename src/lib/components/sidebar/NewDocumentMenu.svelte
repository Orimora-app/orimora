<script lang="ts">
	/**
	 * Dropdown attached to a collection's "+" button. Lets the user create a
	 * blank document (default, top item) or pick one of the team's templates.
	 * Rendered only when at least one template exists — otherwise the caller
	 * keeps the plain one-click "+" button to preserve the fast path.
	 */
	import { DropdownMenu } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import * as m from '$lib/paraglide/messages.js';

	interface TemplateOption {
		id: string;
		name: string;
		emoji: string | null;
	}

	interface TriggerArgs {
		props: Record<string, unknown>;
	}

	interface Props {
		templates: TemplateOption[];
		onBlank: () => void;
		onTemplate: (templateId: string) => void;
		trigger: Snippet<[TriggerArgs]>;
	}

	let { templates, onBlank, onTemplate, trigger }: Props = $props();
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
			aria-label={m.sidebar_new_doc_menu_label()}
			align="start"
			sideOffset={4}
		>
			<DropdownMenu.Item
				class="ctx-menu__item"
				data-testid="menu-new-doc-blank"
				onSelect={onBlank}
			>
				<span class="new-doc-emoji" aria-hidden="true">📄</span>
				{m.sidebar_new_doc_blank()}
			</DropdownMenu.Item>

			<DropdownMenu.Separator class="ctx-menu__separator" />
			<DropdownMenu.Group>
				<DropdownMenu.GroupHeading class="ctx-menu__heading">
					{m.sidebar_new_doc_from_template()}
				</DropdownMenu.GroupHeading>
				{#each templates as tmpl (tmpl.id)}
					<DropdownMenu.Item
						class="ctx-menu__item"
						data-testid="menu-new-doc-template"
						onSelect={() => onTemplate(tmpl.id)}
					>
						<span class="new-doc-emoji" aria-hidden="true">{tmpl.emoji ?? '📋'}</span>
						<span class="new-doc-label">{tmpl.name}</span>
					</DropdownMenu.Item>
				{/each}
			</DropdownMenu.Group>
		</DropdownMenu.Content>
	</DropdownMenu.Portal>
</DropdownMenu.Root>

<style>
	.new-doc-emoji {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 16px;
		font-size: 14px;
		line-height: 1;
		flex-shrink: 0;
	}

	.new-doc-label {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}
</style>
