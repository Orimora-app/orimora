<script lang="ts">
	/** The user's API keys as links to the page that sets each key's reach. */
	let { keys }: { keys: Array<{ id: string; name: string; keyPrefix: string }> } = $props();
</script>

<ul class="key-list">
	{#each keys as key (key.id)}
		<li>
			<a class="key-link" href="/settings/developers/scopes?keyId={key.id}">
				<span class="key-name">{key.name}</span>
				<span class="key-prefix">{key.keyPrefix}…</span>
			</a>
		</li>
	{/each}
</ul>

<style>
	.key-list {
		list-style: none;
		padding: 0;
		margin: var(--space-3) 0 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.key-link {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		background: var(--color-bg-secondary);
		border-radius: var(--radius-md);
		text-decoration: none;
		color: var(--color-text);
		min-height: var(--touch-target);
		transition: background var(--transition-fast);

		&:hover {
			background: var(
				--color-bg-tertiary,
				color-mix(in srgb, var(--color-bg-secondary) 80%, var(--color-text) 8%)
			);
		}
	}

	.key-name {
		font-weight: var(--font-weight-semibold);
		font-size: var(--text-sm);
	}

	.key-prefix {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}
</style>
