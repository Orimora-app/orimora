<script lang="ts">
	import { m } from '$lib/paraglide/messages.js';

	let downloading = $state(false);
	let error = $state<string | null>(null);

	async function exportData(): Promise<void> {
		downloading = true;
		error = null;
		try {
			const res = await fetch('/api/users.export');
			if (!res.ok) {
				if (res.status === 429) {
					error = m.account_data_export_rate_limited();
				} else {
					error = m.account_data_export_error();
				}
				return;
			}
			const blob = await res.blob();
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			const stamp = new Date().toISOString().slice(0, 10);
			a.download = `orimora-export-${stamp}.zip`;
			document.body.appendChild(a);
			a.click();
			a.remove();
			URL.revokeObjectURL(url);
		} catch {
			error = m.account_data_export_error();
		} finally {
			downloading = false;
		}
	}
</script>

<svelte:head>
	<title>{m.account_data_title()}</title>
</svelte:head>

<div class="account-page">
	<h1 class="page-title">{m.account_data_title()}</h1>

	<section class="card">
		<h2 class="card-title">{m.account_data_export_heading()}</h2>
		<p class="card-desc">{m.account_data_export_desc()}</p>
		{#if error}
			<p class="msg msg--err" role="alert">{error}</p>
		{/if}
		<button type="button" class="btn-primary" onclick={exportData} disabled={downloading}>
			{downloading ? m.account_data_export_downloading() : m.account_data_export_button()}
		</button>
		<p class="hint">{m.account_data_export_hint()}</p>
	</section>

	<section class="card">
		<h2 class="card-title">{m.account_data_privacy_heading()}</h2>
		<p class="card-desc">{m.account_data_privacy_desc()}</p>
		<a class="link" href="/privacy">{m.account_data_privacy_link()}</a>
	</section>
</div>

<style>
	.account-page {
		max-width: 640px;
	}
	.page-title {
		margin: 0 0 var(--space-6);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}
	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6);
		margin-bottom: var(--space-4);
	}
	.card-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}
	.card-desc {
		margin: 0 0 var(--space-4);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.btn-primary {
		min-height: 40px;
		padding: var(--space-2) var(--space-5);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
	}
	.btn-primary:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
	.hint {
		margin: var(--space-3) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}
	.msg {
		margin: 0 0 var(--space-3);
		font-size: var(--text-sm);
	}
	.msg--err {
		color: var(--color-danger);
	}
	.link {
		font-size: var(--text-sm);
		color: var(--color-accent);
	}
</style>
