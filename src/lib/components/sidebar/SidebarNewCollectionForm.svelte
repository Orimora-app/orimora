<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		canWrite: boolean;
		showInput: boolean;
		name: string;
		loading: boolean;
		error: string | null;
		inputEl?: HTMLInputElement | null;
		onSubmit: () => void;
		onCancel: () => void;
		onKeydown: (e: KeyboardEvent) => void;
		onOpenForm: () => void;
	}

	let {
		canWrite,
		showInput,
		name = $bindable(),
		loading,
		error,
		inputEl = $bindable(null),
		onSubmit,
		onCancel,
		onKeydown,
		onOpenForm,
	}: Props = $props();
</script>

{#snippet iconPlus(size: number)}
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2.5"
		stroke-linecap="round"
		aria-hidden="true"
	>
		<line x1="12" y1="5" x2="12" y2="19" />
		<line x1="5" y1="12" x2="19" y2="12" />
	</svg>
{/snippet}

{#snippet iconClose(size: number)}
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2.5"
		stroke-linecap="round"
		aria-hidden="true"
	>
		<line x1="18" y1="6" x2="6" y2="18" />
		<line x1="6" y1="6" x2="18" y2="18" />
	</svg>
{/snippet}

{#snippet iconCheck()}
	<svg
		width="12"
		height="12"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2.5"
		stroke-linecap="round"
		aria-hidden="true"
	>
		<polyline points="20 6 9 17 4 12" />
	</svg>
{/snippet}

{#snippet iconSpinner()}
	<svg
		class="spinner"
		width="12"
		height="12"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2.5"
		aria-hidden="true"
	>
		<path d="M12 2a10 10 0 0 1 0 20" stroke-opacity="0.25" />
		<path d="M12 2a10 10 0 0 1 10 10" />
	</svg>
{/snippet}

{#if canWrite}
	<div class="new-collection-section">
		{#if showInput}
			<div
				class="new-collection-form"
				role="group"
				aria-label={m.sidebar_create_collection()}
			>
				<input
					bind:this={inputEl}
					bind:value={name}
					onkeydown={onKeydown}
					type="text"
					placeholder={m.sidebar_collection_name_placeholder()}
					disabled={loading}
					maxlength="100"
					aria-label={m.sidebar_new_collection_name_label()}
				/>
				<button
					class="form-btn confirm"
					onclick={onSubmit}
					disabled={loading || !name.trim()}
					aria-label={m.sidebar_create_collection()}
				>
					{#if loading}
						{@render iconSpinner()}
					{:else}
						{@render iconCheck()}
					{/if}
				</button>
				<button class="form-btn cancel" onclick={onCancel} aria-label={m.cancel()}>
					{@render iconClose(12)}
				</button>
			</div>
			{#if error}
				<p class="form-error" role="alert">{error}</p>
			{/if}
		{:else}
			<button class="new-collection-btn" onclick={onOpenForm}>
				{@render iconPlus(13)}
				{m.sidebar_new_collection()}
			</button>
		{/if}
	</div>
{/if}

<style>
	.new-collection-section {
		margin-top: auto;
		padding: 8px 8px 4px;
		border-top: 1px solid var(--color-border);
	}

	.new-collection-btn {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		min-height: var(--touch-target);
		padding: 0 8px;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--color-text-tertiary);
		font-size: 13px;
		font-family: inherit;
		cursor: pointer;
		text-align: left;
		transition:
			background 0.1s,
			color 0.1s;
	}

	.new-collection-btn:hover {
		background: var(--color-sidebar-item-hover);
		color: var(--color-text);
	}

	.new-collection-form {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	.new-collection-form input {
		flex: 1;
		height: 28px;
		padding: 0 8px;
		border: 1px solid var(--color-accent);
		border-radius: 5px;
		background: var(--color-surface);
		color: var(--color-text);
		font-size: 13px;
		font-family: inherit;
		outline: none;
		min-width: 0;
	}

	.new-collection-form input:disabled {
		opacity: 0.6;
	}

	.form-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border: 1px solid var(--color-border);
		border-radius: 5px;
		background: transparent;
		cursor: pointer;
		flex-shrink: 0;
		transition:
			background 0.1s,
			color 0.1s,
			border-color 0.1s;
		padding: 0;
	}

	.form-btn.confirm {
		color: var(--color-accent);
		border-color: var(--color-accent);
	}

	.form-btn.confirm:hover:not(:disabled) {
		background: var(--color-accent);
		color: var(--color-text-inverse);
	}

	.form-btn.confirm:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.form-btn.cancel {
		color: var(--color-text-tertiary);
	}

	.form-btn.cancel:hover {
		background: var(--color-sidebar-item-hover);
		color: var(--color-text);
	}

	.form-error {
		margin: 4px 0 0;
		padding: 0;
		font-size: 11px;
		color: var(--color-danger);
		line-height: 1.4;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.spinner {
		animation: spin 0.7s linear infinite;
		transform-origin: center;
	}
</style>
