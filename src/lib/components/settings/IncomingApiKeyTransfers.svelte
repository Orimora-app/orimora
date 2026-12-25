<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import { copyTextToClipboard } from '#lib/browser/clipboard.ts';
	import { acceptTransfer, cancelTransfer } from '#lib/client/apiKeyTransfers.ts';
	import type { OwnershipTransferView } from '#lib/server/services/api-key-ownership.ts';

	let { incoming, onChanged }: { incoming: OwnershipTransferView[]; onChanged: () => void } =
		$props();

	let busyId = $state<string | null>(null);
	let rotate = $state<Record<string, boolean>>({});
	/** New token shown once after an accept-with-rotation, keyed by transfer id. */
	let newToken = $state<{ transferId: string; token: string } | null>(null);

	async function accept(t: OwnershipTransferView): Promise<void> {
		if (busyId) return;
		busyId = t.id;
		try {
			const res = await acceptTransfer(t.id, rotate[t.id] ?? false);
			if (res.token) newToken = { transferId: t.id, token: res.token };
			toast.success(m.settings_developers_transfer_accepted());
			onChanged();
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : m.settings_developers_transfer_error()
			);
		} finally {
			busyId = null;
		}
	}

	async function decline(t: OwnershipTransferView): Promise<void> {
		if (busyId) return;
		busyId = t.id;
		try {
			await cancelTransfer(t.id);
			toast.success(m.settings_developers_transfer_declined());
			onChanged();
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : m.settings_developers_transfer_error()
			);
		} finally {
			busyId = null;
		}
	}

	async function copyToken(): Promise<void> {
		if (!newToken) return;
		const ok = await copyTextToClipboard(newToken.token);
		if (ok) toast.success(m.settings_developers_transfer_new_token_title());
	}
</script>

{#if incoming.length > 0}
	<section class="card">
		<h2 class="card-title">{m.settings_developers_transfer_incoming_title()}</h2>
		<p class="card-desc">{m.settings_developers_transfer_incoming_desc()}</p>

		<ul class="item-list">
			{#each incoming as t (t.id)}
				<li class="item-row">
					<div class="item-info">
						<span class="item-name">
							{m.settings_developers_transfer_incoming_label({
								key: t.keyName ?? '—',
								from: t.fromUserName ?? '—',
							})}
						</span>
						{#if t.keyScopes && t.keyScopes.length > 0}
							<span class="scopes">
								{#each t.keyScopes as scope (scope)}
									<span class="scope-badge">{scope}</span>
								{/each}
							</span>
						{/if}
						<label class="rotate">
							<input
								type="checkbox"
								bind:checked={rotate[t.id]}
								disabled={busyId === t.id}
							/>
							{m.settings_developers_transfer_rotate_token()}
						</label>
						{#if newToken?.transferId === t.id}
							<div class="new-token">
								<span class="new-token__label">
									{m.settings_developers_transfer_new_token_title()}
								</span>
								<code>{newToken.token}</code>
								<button class="btn-sm" type="button" onclick={copyToken}>⧉</button>
							</div>
						{/if}
					</div>
					<div class="item-actions">
						<button
							class="btn-sm btn-primary"
							type="button"
							onclick={() => accept(t)}
							disabled={busyId === t.id}
						>
							{m.settings_developers_transfer_accept()}
						</button>
						<button
							class="btn-sm"
							type="button"
							onclick={() => decline(t)}
							disabled={busyId === t.id}
						>
							{m.settings_developers_transfer_decline()}
						</button>
					</div>
				</li>
			{/each}
		</ul>
	</section>
{/if}

<style>
	.card {
		padding: var(--space-4, 1rem);
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-md, 8px);
		background: var(--color-surface, #fff);
	}
	.card-title {
		margin: 0 0 var(--space-1, 0.25rem);
		font-size: 1.1rem;
	}
	.card-desc {
		margin: 0 0 var(--space-3, 0.75rem);
		color: var(--color-text-muted, #666);
		font-size: 0.9em;
	}
	.item-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-3, 0.75rem);
	}
	.item-row {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: var(--space-3, 0.75rem);
		padding-block: var(--space-2, 0.5rem);
		border-bottom: 1px solid var(--color-border-subtle, #f0f0f0);
	}
	.item-info {
		display: flex;
		flex-direction: column;
		gap: var(--space-1, 0.25rem);
		min-width: 0;
	}
	.item-name {
		font-weight: 600;
	}
	.scopes {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1, 0.25rem);
	}
	.scope-badge {
		font-size: 0.7em;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 2px var(--space-2, 0.5rem);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-surface-subtle, #f0f0f0);
		color: var(--color-text-muted, #555);
	}
	.rotate {
		display: flex;
		align-items: center;
		gap: var(--space-2, 0.5rem);
		font-size: 0.85em;
		color: var(--color-text-muted, #666);
	}
	.rotate input {
		min-width: 20px;
		min-height: 20px;
	}
	.new-token {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2, 0.5rem);
		margin-top: var(--space-2, 0.5rem);
	}
	.new-token__label {
		flex-basis: 100%;
		font-size: 0.8em;
		color: var(--color-text-muted, #666);
	}
	.new-token code {
		font-family: var(--font-mono, monospace);
		font-size: 0.85em;
		word-break: break-all;
		background: var(--color-surface-subtle, #f5f5f5);
		padding: var(--space-1, 0.25rem) var(--space-2, 0.5rem);
		border-radius: var(--radius-sm, 6px);
	}
	.item-actions {
		display: flex;
		gap: var(--space-2, 0.5rem);
	}
	.btn-sm {
		min-height: var(--touch-target);
		padding: var(--space-1, 0.25rem) var(--space-3, 0.75rem);
		cursor: pointer;
		border: 1px solid var(--color-border, #d1d5db);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #111);
	}
	.btn-primary {
		background: var(--color-accent, #2563eb);
		color: var(--color-on-accent, #fff);
		border-color: var(--color-accent, #2563eb);
	}
	button:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
</style>
