<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		icon?: Snippet;
		title: string;
		description?: string;
		/** Optional call-to-action */
		action?: Snippet;
	}

	let { icon, title, description, action }: Props = $props();
</script>

<div class="empty-state" role="status" aria-live="polite">
	{#if icon}
		<div class="empty-icon" aria-hidden="true">
			{@render icon()}
		</div>
	{/if}
	<p class="empty-title">{title}</p>
	{#if description}
		<p class="empty-description">{description}</p>
	{/if}
	{#if action}
		<div class="empty-action">
			{@render action()}
		</div>
	{/if}
</div>

<style>
	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: var(--space-3);
		padding: var(--space-12) var(--space-4);
		text-align: center;
		color: var(--color-text-tertiary, #9ca3af);
		min-height: 200px;
	}

	.empty-icon {
		width: 48px;
		height: 48px;
		border-radius: var(--radius-full);
		background: var(--color-bg-secondary, #f3f4f6);
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--color-text-tertiary, #9ca3af);
	}

	.empty-title {
		font-size: var(--text-base, 1rem);
		font-weight: 500;
		color: var(--color-text-secondary, #6b7280);
		margin: 0;
	}

	.empty-description {
		font-size: var(--text-sm, 14px);
		color: var(--color-text-tertiary, #9ca3af);
		margin: 0;
		max-width: 340px;
		line-height: 1.5;
	}

	.empty-action {
		margin-top: var(--space-2);
	}
</style>
