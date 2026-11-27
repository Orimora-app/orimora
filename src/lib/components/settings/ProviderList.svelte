<script lang="ts">
	/**
	 * Identity provider settings: the team's providers, each with its state and
	 * the actions on it (edit, enable or disable, delete). The forms post to the
	 * page's actions.
	 */
	import { enhance } from '$app/forms';
	import { m } from '#lib/paraglide/messages.js';
	import ProviderEditForm, { type EditableProvider } from './ProviderEditForm.svelte';

	interface Props {
		providers: Array<EditableProvider & { enabled: boolean }>;
	}

	let { providers }: Props = $props();

	let editingId = $state<string | null>(null);
</script>

{#if providers.length === 0}
	<p class="empty">{m.identity_no_providers()}</p>
{:else}
	<ul class="idp-list">
		{#each providers as p (p.id)}
			<li class="idp-row">
				<div class="idp-info">
					<span class="idp-name">{p.displayName}</span>
					<span class="idp-meta">
						<span class="badge">{p.type.toUpperCase()}</span>
						{#if p.enabled}
							<span class="badge badge--on">{m.identity_badge_enabled()}</span>
						{:else}
							<span class="badge badge--off">{m.identity_badge_disabled()}</span>
						{/if}
						{#if p.allowedDomains?.length}
							{m.identity_domains_prefix({ domains: p.allowedDomains.join(', ') })}
						{/if}
						{#if p.autoProvision}
							{m.identity_auto_provision_badge({ group: p.defaultGroup })}
						{/if}
					</span>
				</div>
				<div class="idp-actions">
					<button
						type="button"
						class="btn-sm"
						aria-expanded={editingId === p.id}
						onclick={() => (editingId = editingId === p.id ? null : p.id)}
						data-testid="provider-edit"
					>
						{m.identity_btn_edit()}
					</button>
					<form method="POST" action="?/toggle" use:enhance>
						<input type="hidden" name="id" value={p.id} />
						<input type="hidden" name="enabled" value={p.enabled ? 'false' : 'true'} />
						<button type="submit" class="btn-sm">
							{p.enabled ? m.identity_btn_disable() : m.identity_btn_enable()}
						</button>
					</form>
					<form method="POST" action="?/delete" use:enhance>
						<input type="hidden" name="id" value={p.id} />
						<button type="submit" class="btn-sm btn-danger">
							{m.identity_btn_delete()}
						</button>
					</form>
				</div>
				{#if editingId === p.id}
					<ProviderEditForm provider={p} onclose={() => (editingId = null)} />
				{/if}
			</li>
		{/each}
	</ul>
{/if}

<style>
	.empty {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
	}

	.idp-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.idp-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
	}

	.idp-info {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		min-width: 0;
	}

	.idp-name {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.idp-meta {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.badge {
		display: inline-block;
		padding: 0 var(--space-2);
		border-radius: var(--radius-sm);
		background: var(--color-bg);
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

	.idp-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	.btn-sm {
		min-height: var(--touch-target);
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-surface);
		color: var(--color-text);
		font: inherit;
		font-size: var(--text-xs);
		cursor: pointer;
	}

	.btn-danger {
		color: var(--color-danger);
		border-color: var(--color-danger);
	}
</style>
