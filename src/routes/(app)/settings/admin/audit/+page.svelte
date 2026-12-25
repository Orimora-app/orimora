<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	function formatDate(d: Date | string): string {
		return new Date(d).toLocaleString();
	}
</script>

<div class="audit-page">
	<h1 class="audit-title">{m.settings_admin_audit_title()}</h1>
	<p class="audit-desc">{m.settings_admin_audit_desc()}</p>

	{#if data.writeFailures}
		<div class="audit-warning" role="status">
			<strong>{m.settings_admin_audit_write_failures_title()}</strong>
			<p>
				{m.settings_admin_audit_write_failures_body({
					count: data.writeFailures.count,
					first: formatDate(data.writeFailures.firstAt),
					last: formatDate(data.writeFailures.lastAt),
				})}
			</p>
		</div>
	{/if}

	{#if data.events.length === 0}
		<p class="audit-empty">{m.settings_admin_audit_empty()}</p>
	{:else}
		<div class="audit-table-wrapper">
			<table class="audit-table">
				<thead>
					<tr>
						<th>{m.settings_admin_audit_col_time()}</th>
						<th>{m.settings_admin_audit_col_action()}</th>
						<th>{m.settings_admin_audit_col_resource()}</th>
						<th>{m.settings_admin_audit_col_ip()}</th>
					</tr>
				</thead>
				<tbody>
					{#each data.events as event (event.id)}
						<tr>
							<td class="audit-cell--time">{formatDate(event.createdAt)}</td>
							<td><code>{event.action}</code></td>
							<td>
								{event.resourceType}{event.resourceId
									? ` (${event.resourceId.slice(0, 8)}…)`
									: ''}
							</td>
							<td class="audit-cell--ip">{event.ipAddress ?? '—'}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>

<style>
	.audit-page {
		max-width: 900px;
	}

	.audit-title {
		font-size: 1.5rem;
		font-weight: 700;
		margin: 0 0 8px;
	}

	.audit-desc {
		color: var(--text-secondary, #6b7280);
		font-size: 14px;
		margin: 0 0 24px;
	}

	.audit-warning {
		margin-block: 0 var(--space-6, 1.5rem);
		padding: var(--space-3, 0.75rem) var(--space-4, 1rem);
		border: 1px solid var(--color-warning, #b45309);
		border-radius: var(--radius-md, 0.375rem);
		background: color-mix(in srgb, var(--color-warning, #b45309) 10%, transparent);
		font-size: 0.875rem;
	}

	.audit-warning p {
		margin-block: var(--space-1, 0.25rem) 0;
	}

	.audit-empty {
		color: var(--text-secondary, #6b7280);
		font-style: italic;
		text-align: center;
		padding: 40px 0;
	}

	.audit-table-wrapper {
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
	}

	.audit-table {
		width: 100%;
		border-collapse: collapse;
		font-size: 13px;
	}

	.audit-table th {
		text-align: left;
		padding: 8px 12px;
		font-weight: 600;
		border-bottom: 2px solid var(--border, #e5e7eb);
		white-space: nowrap;
	}

	.audit-table td {
		padding: 8px 12px;
		border-bottom: 1px solid var(--border, #e5e7eb);
		vertical-align: top;
	}

	.audit-cell--time {
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
		color: var(--text-secondary, #6b7280);
		font-size: 12px;
	}

	.audit-cell--ip {
		font-family: ui-monospace, monospace;
		font-size: 12px;
		color: var(--text-secondary, #6b7280);
	}

	.audit-table code {
		background: var(--bg-code, rgba(0, 0, 0, 0.06));
		padding: 1px 5px;
		border-radius: 3px;
		font-size: 12px;
	}
</style>
