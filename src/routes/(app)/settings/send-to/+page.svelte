<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let label = $state('');
	let url = $state('');
	let secret = $state('');
	let creating = $state(false);
	let error = $state<string | null>(null);
	/** Raw secret of the just-created endpoint — shown once. */
	let newSecret = $state<string | null>(null);
	let copied = $state(false);

	async function createEndpoint(e: SubmitEvent) {
		e.preventDefault();
		if (creating || !label.trim() || !url.trim()) return;
		creating = true;
		error = null;
		newSecret = null;
		try {
			const res = await fetch('/api/push.endpoints.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					label: label.trim(),
					url: url.trim(),
					...(secret.trim().length >= 16 ? { secret: secret.trim() } : {}),
				}),
			});
			const json = (await res.json()) as {
				ok: boolean;
				data?: { secret: string };
				error?: string;
			};
			if (!json.ok || !json.data) throw new Error(json.error ?? 'create');
			newSecret = json.data.secret;
			label = '';
			url = '';
			secret = '';
			await refreshAll();
		} catch (err) {
			error = err instanceof Error ? err.message : m.send_to_error();
		} finally {
			creating = false;
		}
	}

	async function deleteEndpoint(id: string) {
		if (!window.confirm(m.send_to_settings_delete_confirm())) return;
		error = null;
		try {
			const res = await fetch('/api/push.endpoints.delete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id }),
			});
			const json = (await res.json()) as { ok: boolean };
			if (!json.ok) throw new Error('delete');
			await refreshAll();
		} catch {
			error = m.send_to_error();
		}
	}

	async function copySecret() {
		if (!newSecret) return;
		try {
			await navigator.clipboard.writeText(newSecret);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			/* clipboard denied — value stays visible */
		}
	}

	function fmtDate(iso: string | Date): string {
		const d = new Date(iso);
		return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
	}
</script>

<div class="page">
	<header class="page-head">
		<h1>{m.send_to_settings_title()}</h1>
		<p class="desc">{m.send_to_settings_desc()}</p>
	</header>

	{#if error}
		<p class="error" role="alert">{error}</p>
	{/if}

	{#if newSecret}
		<section class="token-box" aria-label={m.send_to_settings_secret_title()}>
			<h2 class="section-title caps">{m.send_to_settings_secret_title()}</h2>
			<p class="warn">{m.send_to_settings_secret_warning()}</p>
			<div class="token-row">
				<code class="token">{newSecret}</code>
				<button class="btn" onclick={copySecret} type="button">
					{copied ? m.folder_share_token_copied() : m.folder_share_token_copy()}
				</button>
			</div>
		</section>
	{/if}

	<section class="card">
		<h2 class="section-title caps">{m.send_to_settings_new()}</h2>
		<form class="create-form" onsubmit={createEndpoint}>
			<input
				class="input"
				type="text"
				bind:value={label}
				placeholder={m.send_to_settings_label_ph()}
				maxlength="100"
				required
			/>
			<input
				class="input"
				type="url"
				bind:value={url}
				placeholder="https://n8n.example.com/webhook/…"
				required
			/>
			<input
				class="input"
				type="text"
				bind:value={secret}
				placeholder={m.send_to_settings_secret_ph()}
			/>
			<button class="btn btn--primary" type="submit" disabled={creating}>
				{creating ? m.folder_share_creating() : m.send_to_settings_create()}
			</button>
		</form>
	</section>

	<section class="card">
		<h2 class="section-title caps">{m.send_to_settings_endpoints()}</h2>
		{#if data.endpoints.length === 0}
			<p class="muted">{m.send_to_settings_none()}</p>
		{:else}
			<ul class="ep-list" role="list">
				{#each data.endpoints as ep (ep.id)}
					<li class="ep-row">
						<div class="ep-info">
							<span class="ep-label">
								{ep.label}
								{#if !ep.enabled}<span class="badge badge--paused">
										{m.send_to_settings_paused()}
									</span>{/if}
							</span>
							<code class="ep-url">{ep.url}</code>
							{#if ep.lastErrorMessage}
								<span class="ep-err">{ep.lastErrorMessage}</span>
							{/if}
						</div>
						<button
							class="btn btn--danger"
							onclick={() => deleteEndpoint(ep.id)}
							type="button"
						>
							{m.send_to_settings_delete()}
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<section class="card">
		<h2 class="section-title caps">{m.send_to_settings_deliveries()}</h2>
		{#if data.deliveries.length === 0}
			<p class="muted">{m.send_to_settings_no_deliveries()}</p>
		{:else}
			<ul class="del-list" role="list">
				{#each data.deliveries as d (d.id)}
					<li class="del-row">
						<span class="del-status del-status--{d.status}">{d.status}</span>
						<span class="del-meta">
							{d.trigger}{d.httpStatus ? ` · ${d.httpStatus}` : ''}
						</span>
						<span class="del-date">{fmtDate(d.createdAt)}</span>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>

<style>
	.page {
		display: flex;
		flex-direction: column;
		gap: var(--space-5);
		max-width: 720px;
	}
	.page-head h1 {
		font-size: var(--text-xl, 20px);
		font-weight: var(--font-weight-semibold, 600);
		margin: 0 0 var(--space-1);
	}
	.desc {
		color: var(--color-text-secondary, #4a5568);
		font-size: var(--text-sm, 14px);
		margin: 0;
	}
	.error {
		color: var(--color-danger, #d83737);
		font-size: var(--text-sm, 14px);
		margin: 0;
	}
	.card {
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-lg, 8px);
		padding: var(--space-4);
		background: var(--color-surface, #fff);
	}
	.section-title {
		font-size: var(--text-xs, 12px);
		font-weight: var(--font-weight-semibold, 600);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary, #718096);
		margin: 0 0 var(--space-3);
	}
	.create-form {
		display: grid;
		gap: var(--space-2);
		grid-template-columns: 1fr;
	}
	@media (min-width: 640px) {
		.create-form {
			grid-template-columns: 1fr 1.5fr 1fr auto;
			align-items: center;
		}
	}
	.input {
		min-height: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-md, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a1a1a);
		font-size: var(--text-sm, 14px);
		font-family: inherit;
		width: 100%;
		box-sizing: border-box;
	}
	.input:focus {
		outline: none;
		border-color: var(--color-accent, #0069db);
		box-shadow: 0 0 0 3px var(--color-accent-subtle, #e8f0fe);
	}
	.btn {
		min-height: var(--touch-target);
		padding: 0 var(--space-4);
		border-radius: var(--radius-md, 6px);
		border: 1px solid var(--color-border, #e8ebed);
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a1a1a);
		font-size: var(--text-sm, 14px);
		font-family: inherit;
		font-weight: var(--font-weight-medium, 500);
		cursor: pointer;
	}
	.btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.btn--primary {
		background: var(--color-accent, #0069db);
		color: var(--color-on-accent, #fff);
		border-color: transparent;
	}
	.btn--danger {
		color: var(--color-danger, #d83737);
		border-color: var(--color-danger-subtle, #fde8e8);
	}
	.btn--danger:hover {
		background: var(--color-danger-subtle, #fde8e8);
	}
	.token-box {
		border: 1px solid var(--color-warning-border, #f0d9a8);
		background: var(--color-warning-subtle, #fdf6e7);
		border-radius: var(--radius-md, 6px);
		padding: var(--space-4);
	}
	.warn {
		font-size: var(--text-sm, 14px);
		color: var(--color-warning-text, #92600a);
		margin: 0 0 var(--space-2);
	}
	.token-row {
		display: flex;
		gap: var(--space-2);
		align-items: stretch;
	}
	.token {
		flex: 1;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-md, 6px);
		background: var(--color-surface, #fff);
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs, 12px);
		word-break: break-all;
	}
	.ep-list,
	.del-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	.ep-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md, 6px);
		background: var(--color-bg-secondary, #f8f9fa);
	}
	.ep-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.ep-label {
		font-size: var(--text-sm, 14px);
		font-weight: var(--font-weight-medium, 500);
		color: var(--color-text, #1a1a1a);
		display: inline-flex;
		gap: var(--space-2);
		align-items: center;
	}
	.ep-url {
		font-family: var(--font-mono, monospace);
		font-size: 11px;
		color: var(--color-text-tertiary, #718096);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ep-err {
		font-size: 11px;
		color: var(--color-danger, #d83737);
	}
	.badge--paused {
		font-size: 10px;
		padding: 1px var(--space-2);
		border-radius: var(--radius-sm, 4px);
		background: var(--color-warning-subtle, #fdf6e7);
		color: var(--color-warning-text, #92600a);
	}
	.muted {
		color: var(--color-text-tertiary, #718096);
		font-size: var(--text-sm, 14px);
		margin: 0;
	}
	.del-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		font-size: var(--text-sm, 14px);
	}
	.del-status {
		font-weight: var(--font-weight-medium, 500);
		min-width: 64px;
	}
	.del-status--success {
		color: var(--color-success, #1a7f4b);
	}
	.del-status--failed {
		color: var(--color-danger, #d83737);
	}
	.del-status--pending {
		color: var(--color-text-tertiary, #718096);
	}
	.del-meta {
		flex: 1;
		color: var(--color-text-secondary, #4a5568);
	}
	.del-date {
		color: var(--color-text-tertiary, #718096);
		font-size: var(--text-xs, 12px);
	}
</style>
