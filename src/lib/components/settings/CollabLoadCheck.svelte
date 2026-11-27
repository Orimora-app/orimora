<script lang="ts">
	/**
	 * Admin dashboard: finds documents the editor cannot open for editing,
	 * because their stored body does not convert. Runs on demand: the check
	 * converts every document that was never opened, which takes a moment on a
	 * large workspace.
	 */
	import { m } from '#lib/paraglide/messages.js';

	interface Report {
		checked: number;
		unloadable: Array<{ id: string; title: string; reason: string }>;
		truncated: boolean;
	}

	let busy = $state(false);
	let failed = $state(false);
	let report = $state.raw<Report | null>(null);

	async function run() {
		busy = true;
		failed = false;
		try {
			const res = await fetch('/api/admin/collab.loadCheck', { method: 'POST' });
			const json = (await res.json().catch(() => null)) as {
				ok?: boolean;
				data?: Report;
			} | null;
			if (res.ok && json?.ok && json.data) report = json.data;
			else failed = true;
		} catch {
			failed = true;
		} finally {
			busy = false;
		}
	}
</script>

<section class="card">
	<h2 class="card-title">{m.admin_load_check_title()}</h2>
	<p class="desc">{m.admin_load_check_desc()}</p>
	<button type="button" class="btn" onclick={run} disabled={busy} data-testid="load-check-run">
		{busy ? m.admin_load_check_running() : m.admin_load_check_run()}
	</button>

	{#if failed}
		<p class="result result--error" role="alert">{m.admin_load_check_failed()}</p>
	{:else if report && report.unloadable.length === 0}
		<p class="result result--ok" role="status">
			{m.admin_load_check_all_fine({ count: report.checked })}
		</p>
	{:else if report}
		<p class="result result--error" role="status">
			{m.admin_load_check_found({
				count: report.unloadable.length,
				checked: report.checked,
			})}
			{#if report.truncated}{m.admin_load_check_truncated()}{/if}
		</p>
		<ul class="list">
			{#each report.unloadable as doc (doc.id)}
				<li class="item">
					<a href="/doc/{doc.id}" class="item-title">{doc.title}</a>
					<span class="item-reason">{doc.reason}</span>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<style>
	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6);
		margin-block-end: var(--space-6);
	}

	.card-title {
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		margin: 0 0 var(--space-2);
	}

	.desc {
		margin: 0 0 var(--space-4);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.btn {
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
		font: inherit;
		font-size: var(--text-sm);
		cursor: pointer;
	}

	.btn:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.result {
		margin: var(--space-4) 0 0;
		font-size: var(--text-sm);
	}

	.result--ok {
		color: var(--color-success);
	}

	.result--error {
		color: var(--color-danger);
	}

	.list {
		list-style: none;
		margin: var(--space-3) 0 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.item {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		min-width: 0;
	}

	.item-title {
		display: inline-flex;
		align-items: center;
		min-height: var(--touch-target);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-accent);
		overflow-wrap: anywhere;
	}

	.item-reason {
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		overflow-wrap: anywhere;
	}
</style>
