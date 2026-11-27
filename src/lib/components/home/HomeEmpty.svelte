<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import { createDocumentAndOpen } from './new-document';

	interface Props {
		/** Collection a first document is created in; `null` when none exists yet. */
		collectionId: string | null;
	}

	let { collectionId }: Props = $props();
	let creating = $state(false);

	async function createDocument() {
		if (!collectionId || creating) return;
		creating = true;
		await createDocumentAndOpen(collectionId);
		creating = false;
	}
</script>

<EmptyState
	title={m.home_empty_title()}
	description={collectionId ? m.home_empty_description_ready() : m.home_empty_description()}
>
	{#snippet icon()}
		<svg
			width="24"
			height="24"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
			<polyline points="14 2 14 8 20 8" />
			<line x1="16" y1="13" x2="8" y2="13" />
			<line x1="16" y1="17" x2="8" y2="17" />
			<line x1="10" y1="9" x2="8" y2="9" />
		</svg>
	{/snippet}
	{#snippet action()}
		{#if collectionId}
			<button type="button" class="create" onclick={createDocument} disabled={creating}>
				{m.getting_started_document_action()}
			</button>
		{/if}
	{/snippet}
</EmptyState>

<style>
	.create {
		min-height: var(--touch-target);
		padding: 0 var(--space-4);
		border: none;
		border-radius: var(--radius-sm);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font: inherit;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
	}

	.create:hover:not(:disabled) {
		background: var(--color-accent-hover);
	}

	.create:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.create:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
</style>
