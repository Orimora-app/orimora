<script lang="ts">
	/**
	 * Labelled on/off switch with an optional hint. With `name` set it also
	 * renders a hidden field carrying `true`/`false`, so it works in a plain
	 * form post (an unchecked checkbox would otherwise send nothing).
	 */
	interface Props {
		id: string;
		label: string;
		hint?: string;
		name?: string;
		checked: boolean;
	}

	let { id, label, hint, name, checked = $bindable() }: Props = $props();
</script>

{#if name}
	<input type="hidden" {name} value={checked ? 'true' : 'false'} />
{/if}
<label class="toggle" for={id}>
	<input
		{id}
		class="toggle-input"
		type="checkbox"
		role="switch"
		aria-checked={checked}
		aria-describedby={hint ? `${id}-hint` : undefined}
		bind:checked
	/>
	<span class="toggle-track" aria-hidden="true">
		<span class="toggle-thumb"></span>
	</span>
	<span class="toggle-label">{label}</span>
</label>
{#if hint}
	<p id="{id}-hint" class="toggle-hint">{hint}</p>
{/if}

<style>
	.toggle {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-height: var(--touch-target);
		cursor: pointer;
		user-select: none;
	}

	.toggle-input {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	.toggle-track {
		position: relative;
		flex-shrink: 0;
		width: 44px;
		height: 24px;
		border-radius: var(--radius-full, 999px);
		background: var(--color-border);
		transition: background var(--transition-fast);
	}

	.toggle-input:checked + .toggle-track {
		background: var(--color-accent);
	}

	.toggle-thumb {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		background: var(--color-text-inverse);
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
		transition: transform var(--transition-fast);
	}

	.toggle-input:checked + .toggle-track .toggle-thumb {
		transform: translateX(20px);
	}

	.toggle-input:focus-visible + .toggle-track {
		box-shadow:
			0 0 0 2px var(--color-bg),
			0 0 0 4px var(--color-accent);
	}

	.toggle-label {
		font-size: var(--text-sm);
		color: var(--color-text);
	}

	.toggle-hint {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	@media (prefers-reduced-motion: reduce) {
		.toggle-track,
		.toggle-thumb {
			transition: none;
		}
	}
</style>
