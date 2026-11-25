<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';

	const rows = [
		{
			data: () => m.privacy_table_account(),
			where: () => m.privacy_table_account_where(),
			retention: () => m.privacy_table_account_retention(),
		},
		{
			data: () => m.privacy_table_content(),
			where: () => m.privacy_table_content_where(),
			retention: () => m.privacy_table_content_retention(),
		},
		{
			data: () => m.privacy_table_files(),
			where: () => m.privacy_table_files_where(),
			retention: () => m.privacy_table_files_retention(),
		},
		{
			data: () => m.privacy_table_audit(),
			where: () => m.privacy_table_audit_where(),
			retention: () => m.privacy_table_audit_retention(),
		},
	];
</script>

<svelte:head>
	<title>{m.privacy_title()}</title>
</svelte:head>

<div class="privacy-page">
	<h1 class="page-title">{m.privacy_title()}</h1>
	<p class="page-desc">{m.privacy_intro()}</p>

	<section class="card">
		<h2 class="card-title">{m.privacy_what_heading()}</h2>
		<table class="data-table">
			<thead>
				<tr>
					<th>{m.privacy_col_data()}</th>
					<th>{m.privacy_col_where()}</th>
					<th>{m.privacy_col_retention()}</th>
				</tr>
			</thead>
			<tbody>
				{#each rows as r (r.data())}
					<tr>
						<td>{r.data()}</td>
						<td>{r.where()}</td>
						<td>{r.retention()}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</section>

	<section class="card">
		<h2 class="card-title">{m.privacy_rights_heading()}</h2>
		<ul class="rights">
			<li>
				<a class="link" href="/settings/account">{m.privacy_rights_export()}</a>
				<span class="muted">— {m.privacy_rights_export_desc()}</span>
			</li>
			<li>
				<a class="link" href="/settings/profile">{m.privacy_rights_delete()}</a>
				<span class="muted">— {m.privacy_rights_delete_desc()}</span>
			</li>
			<li>
				<span>{m.privacy_rights_audit()}</span>
				<span class="muted">— {m.privacy_rights_audit_desc()}</span>
			</li>
		</ul>
	</section>
</div>

<style>
	.privacy-page {
		max-width: 760px;
		margin: 0 auto;
		padding: var(--space-8) var(--space-6);
	}
	.page-title {
		margin: 0 0 var(--space-2);
		font-size: var(--text-2xl);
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
	}
	.card-title {
		margin: 0 0 var(--space-4);
		font-size: var(--text-base);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}
	.data-table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--text-sm);
	}
	.data-table th,
	.data-table td {
		text-align: left;
		padding: var(--space-2) var(--space-3);
		border-bottom: 1px solid var(--color-border);
		vertical-align: top;
	}
	.data-table th {
		font-weight: var(--font-weight-semibold);
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.data-table td {
		color: var(--color-text);
	}
	.rights {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		font-size: var(--text-sm);
	}
	.link {
		color: var(--color-accent);
		font-weight: var(--font-weight-medium);
	}
	.muted {
		color: var(--color-text-secondary);
	}
</style>
