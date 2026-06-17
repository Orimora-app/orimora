<script lang="ts">
	import type { PageData } from './$types';
	import { invalidateAll } from '$app/navigation';
	import * as m from '$lib/paraglide/messages.js';

	let { data }: { data: PageData } = $props();

	let testing = $state(false);
	let testMsg = $state<string | null>(null);
	let testOk = $state(false);

	const status = $derived(data.status);

	async function sendTest(): Promise<void> {
		testing = true;
		testMsg = null;
		try {
			const res = await fetch('/api/admin/audit.testExport', { method: 'POST' });
			const json = (await res.json()) as { ok: boolean; error?: string };
			testOk = res.ok && json.ok;
			testMsg = testOk
				? m.audit_export_test_ok()
				: (json.error ?? m.audit_export_test_failed());
		} catch {
			testOk = false;
			testMsg = m.audit_export_network_error();
		} finally {
			testing = false;
		}
	}

	async function refresh(): Promise<void> {
		await invalidateAll();
	}
</script>

<svelte:head>
	<title>{m.audit_export_page_title()}</title>
</svelte:head>

<div class="audit-export-page">
	<h1 class="page-title">{m.audit_export_page_title()}</h1>
	<p class="page-desc">
		{@html m.audit_export_description({
			docsLink: `<a href="/docs/guides/audit-export/">${m.audit_export_docs_link_label()}</a>`,
		})}
	</p>

	<section class="card">
		<div class="status-row">
			<span class="label">{m.audit_export_label_status()}</span>
			{#if status.enabled}
				<span class="badge badge--on">{m.audit_export_status_enabled()}</span>
			{:else}
				<span class="badge badge--off">{m.audit_export_status_disabled()}</span>
			{/if}
		</div>
		<div class="status-row">
			<span class="label">{m.audit_export_label_sinks()}</span>
			<span>{status.sinks.length ? status.sinks.join(', ') : '—'}</span>
		</div>
		<div class="status-row">
			<span class="label">{m.audit_export_label_exported_seq()}</span>
			<span>{status.lastSeq}</span>
		</div>
		<div class="status-row">
			<span class="label">{m.audit_export_label_backlog()}</span>
			<span class:warn={status.backlog > 0}>{status.backlog}</span>
		</div>
		<div class="status-row">
			<span class="label">{m.audit_export_label_last_drain()}</span>
			<span
				>{status.lastUpdatedAt
					? new Date(status.lastUpdatedAt).toLocaleString()
					: '—'}</span
			>
		</div>
		<div class="status-row">
			<span class="label">{m.audit_export_label_drain_interval()}</span>
			<span
				>{m.audit_export_drain_interval_value({
					seconds: status.flushIntervalSeconds,
				})}</span
			>
		</div>

		<div class="actions">
			<button type="button" class="btn-sm" onclick={refresh}
				>{m.audit_export_btn_refresh()}</button
			>
			<button
				type="button"
				class="btn-primary"
				onclick={sendTest}
				disabled={testing || !status.enabled}
			>
				{testing ? m.audit_export_btn_sending() : m.audit_export_btn_send_test()}
			</button>
		</div>
		{#if testMsg}
			<p class="msg" class:msg--ok={testOk} class:msg--err={!testOk} role="status">
				{testMsg}
			</p>
		{/if}
	</section>

	<p class="hint">
		{@html m.audit_export_hint({ codeId: '<code>id</code>' })}
	</p>
</div>

<style>
	.audit-export-page {
		max-width: 640px;
	}
	.page-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}
	.page-desc {
		margin: 0 0 var(--space-6);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6);
		margin-bottom: var(--space-4);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.status-row {
		display: flex;
		justify-content: space-between;
		gap: var(--space-4);
		font-size: var(--text-sm);
	}
	.label {
		color: var(--color-text-secondary);
	}
	.badge {
		display: inline-block;
		padding: 0 var(--space-2);
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border);
		font-size: var(--text-xs);
	}
	.badge--on {
		color: var(--color-success);
		border-color: var(--color-success);
	}
	.badge--off {
		color: var(--color-text-tertiary);
	}
	.warn {
		color: var(--color-warning, #ffb020);
		font-weight: var(--font-weight-semibold);
	}
	.actions {
		display: flex;
		gap: var(--space-3);
		margin-top: var(--space-2);
	}
	.msg {
		font-size: var(--text-sm);
		margin: var(--space-1) 0 0;
	}
	.msg--ok {
		color: var(--color-success);
	}
	.msg--err {
		color: var(--color-danger);
	}
	.hint {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		margin-top: var(--space-4);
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
		opacity: 0.5;
		cursor: not-allowed;
	}
	.btn-sm {
		min-height: 36px;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-xs);
		cursor: pointer;
	}
</style>
