<script lang="ts">
	import type { PageData } from './$types';
	import * as m from '$lib/paraglide/messages.js';
	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>{m.settings_confirm_email_title()}</title>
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
			<h1>{m.settings_confirm_email_failed()}</h1>
			<p>{data.error}</p>
			<a href="/settings/profile" class="btn-primary">{m.settings_confirm_email_back()}</a>
		</div>
	{:else if data.state === 'pending'}
		<div class="confirm-card confirm-card--pending">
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
				<polyline points="12 6 12 12 16 14" />
			</svg>
			<h1>{m.settings_confirm_email_pending_title()}</h1>
			<p>{m.settings_confirm_email_pending_body()}</p>
			<a href="/settings/profile" class="btn-primary">{m.settings_confirm_email_back()}</a>
		</div>
	{:else}
		<div class="confirm-card confirm-card--success">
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
				<polyline points="9 12 11.5 14.5 16 9.5" />
			</svg>
			<h1>{m.settings_confirm_email_success_title()}</h1>
			<p>{m.settings_confirm_email_success_body()}</p>
			<a href="/settings/profile" class="btn-primary">{m.settings_confirm_email_back()}</a>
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
		max-width: 400px;
		text-align: center;
	}

	.confirm-card--error {
		border-color: rgba(239, 68, 68, 0.3);
		color: var(--color-danger, #ef4444);
	}

	.confirm-card--pending {
		border-color: rgba(245, 158, 11, 0.3);
		color: var(--color-warning, #f59e0b);
	}

	.confirm-card--success {
		border-color: rgba(34, 197, 94, 0.3);
		color: var(--color-success, #22c55e);
	}

	.confirm-card h1 {
		font-size: var(--text-xl);
		font-weight: 600;
		margin: 0;
	}

	.confirm-card p {
		margin: 0;
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
	}

	.btn-primary {
		display: inline-flex;
		align-items: center;
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-sm);
		background: var(--color-accent, #3b82f6);
		color: #fff;
		font-size: var(--text-sm);
		font-weight: 500;
		text-decoration: none;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-accent-dark, #2563eb);
		}
	}
</style>
