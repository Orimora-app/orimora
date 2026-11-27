<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import { enhance } from '$app/forms';
	import * as m from '#lib/paraglide/messages.js';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let submitting = $state(false);
</script>

<svelte:head>
	<title>{m.settings_confirm_delete_title()}</title>
</svelte:head>

<div class="confirm-page">
	{#if data.state === 'error'}
		<div class="confirm-card confirm-card--error">
			<svg
				width="40"
				height="40"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				aria-hidden="true"
			>
				<circle cx="12" cy="12" r="10" />
				<line x1="15" y1="9" x2="9" y2="15" />
				<line x1="9" y1="9" x2="15" y2="15" />
			</svg>
			<h1>{m.settings_confirm_delete_failed()}</h1>
			<p>{data.error}</p>
			<a href="/settings/profile" class="btn-secondary">
				{m.settings_confirm_delete_back()}
			</a>
		</div>
	{:else}
		<div class="confirm-card">
			<svg
				width="48"
				height="48"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				aria-hidden="true"
				class="warning-icon"
			>
				<path
					d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"
				/>
				<line x1="12" y1="9" x2="12" y2="13" />
				<line x1="12" y1="17" x2="12.01" y2="17" />
			</svg>
			<h1>{m.settings_confirm_delete_title()}</h1>
			<p class="confirm-text">
				{m.settings_confirm_delete_description({ email: data.email })}
			</p>
			<p class="confirm-warning">
				{m.settings_confirm_delete_warning()}
			</p>

			{#if form?.error}
				<p class="form-error" role="alert">{form.error}</p>
			{/if}

			<form
				method="POST"
				class="confirm-actions"
				use:enhance={() => {
					submitting = true;
					return async ({ update }) => {
						await update();
						submitting = false;
					};
				}}
			>
				<input type="hidden" name="token" value={data.token} />
				<button type="submit" class="btn-danger" disabled={submitting}>
					{submitting
						? m.settings_confirm_delete_deleting()
						: m.settings_confirm_delete_confirm()}
				</button>
				<a href="/settings/profile" class="btn-cancel">
					{m.cancel()}
				</a>
			</form>
		</div>
	{/if}
</div>

<style>
	.confirm-page {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 60dvh;
		padding: var(--space-6);
	}

	.confirm-card {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--space-4);
		padding: var(--space-8);
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border);
		background: var(--color-surface);
		max-width: 480px;
		text-align: center;
	}

	.confirm-card--error {
		border-color: rgba(239, 68, 68, 0.3);
		color: var(--color-danger, #ef4444);
	}

	.warning-icon {
		color: var(--color-danger, #ef4444);
	}

	.confirm-card h1 {
		font-size: var(--text-xl);
		font-weight: 600;
		margin: 0;
		color: var(--color-text);
	}

	.confirm-text {
		margin: 0;
		color: var(--color-text-secondary);
		font-size: var(--text-base);
	}

	.confirm-warning {
		margin: 0;
		padding: var(--space-3) var(--space-4);
		background: rgba(239, 68, 68, 0.08);
		border-left: 3px solid var(--color-danger, #ef4444);
		border-radius: var(--radius-sm);
		color: var(--color-text);
		font-size: var(--text-sm);
		text-align: left;
		width: 100%;
		box-sizing: border-box;
	}

	.confirm-actions {
		display: flex;
		gap: var(--space-3);
		flex-wrap: wrap;
		justify-content: center;
		width: 100%;
		margin-top: var(--space-2);
	}

	.btn-danger,
	.btn-secondary,
	.btn-cancel {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		border-radius: var(--radius-sm);
		font-size: var(--text-sm);
		font-weight: 500;
		text-decoration: none;
		cursor: pointer;
		border: 1px solid transparent;
		transition: background var(--transition-fast);
	}

	.btn-danger {
		background: var(--color-danger, #ef4444);
		color: #fff;

		&:hover:not(:disabled) {
			background: var(--color-danger-dark, #dc2626);
		}

		&:disabled {
			opacity: 0.6;
			cursor: not-allowed;
		}
	}

	.btn-secondary {
		background: var(--color-accent, #3b82f6);
		color: #fff;

		&:hover {
			background: var(--color-accent-dark, #2563eb);
		}
	}

	.btn-cancel {
		background: transparent;
		color: var(--color-text-secondary);
		border-color: var(--color-border);

		&:hover {
			background: var(--color-surface-hover, rgba(0, 0, 0, 0.04));
		}
	}

	.form-error {
		margin: 0;
		color: var(--color-danger, #ef4444);
		font-size: var(--text-sm);
	}
</style>
