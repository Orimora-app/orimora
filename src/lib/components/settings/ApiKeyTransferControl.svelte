<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import { initiateTransfer, cancelTransfer } from '#lib/client/apiKeyTransfers.ts';
	import type { OwnershipTransferView } from '#lib/server/services/api-key-ownership.ts';

	interface Member {
		id: string;
		name: string | null;
		email?: string | null;
	}

	let {
		keyId,
		members,
		pendingOutgoing = null,
		onChanged,
	}: {
		keyId: string;
		members: Member[];
		pendingOutgoing?: OwnershipTransferView | null;
		onChanged: () => void;
	} = $props();

	let open = $state(false);
	let selected = $state('');
	let busy = $state(false);

	function label(member: Member): string {
		return member.name ?? member.email ?? member.id;
	}

	async function submit(): Promise<void> {
		if (!selected || busy) return;
		busy = true;
		try {
			await initiateTransfer(keyId, selected);
			toast.success(m.settings_developers_transfer_sent());
			open = false;
			selected = '';
			onChanged();
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : m.settings_developers_transfer_error()
			);
		} finally {
			busy = false;
		}
	}

	async function cancel(): Promise<void> {
		if (!pendingOutgoing || busy) return;
		busy = true;
		try {
			await cancelTransfer(pendingOutgoing.id);
			toast.success(m.settings_developers_transfer_cancelled());
			onChanged();
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : m.settings_developers_transfer_error()
			);
		} finally {
			busy = false;
		}
	}
</script>

{#if pendingOutgoing}
	<span class="pending">
		{m.settings_developers_transfer_outgoing_pending({
			to: pendingOutgoing.toUserName ?? '—',
		})}
	</span>
	<button class="btn-link" type="button" onclick={cancel} disabled={busy}>
		{m.settings_developers_transfer_cancel()}
	</button>
{:else if open}
	<div class="transfer-form">
		<label class="visually-hidden" for="transfer-{keyId}">
			{m.settings_developers_transfer_to()}
		</label>
		<select id="transfer-{keyId}" bind:value={selected} disabled={busy}>
			<option value="" disabled>{m.settings_developers_transfer_select_member()}</option>
			{#each members as member (member.id)}
				<option value={member.id}>{label(member)}</option>
			{/each}
		</select>
		<button class="btn-sm" type="button" onclick={submit} disabled={busy || !selected}>
			{m.settings_developers_transfer_submit()}
		</button>
		<button class="btn-link" type="button" onclick={() => (open = false)} disabled={busy}>
			{m.settings_developers_transfer_cancel()}
		</button>
		<p class="hint">{m.settings_developers_transfer_hint()}</p>
	</div>
{:else if members.length > 0}
	<button class="btn-sm" type="button" onclick={() => (open = true)}>
		{m.settings_developers_transfer_owner()}
	</button>
{:else}
	<span class="hint">{m.settings_developers_transfer_no_members()}</span>
{/if}

<style>
	.transfer-form {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2, 0.5rem);
	}
	select {
		min-height: var(--touch-target);
		padding: var(--space-1, 0.25rem) var(--space-2, 0.5rem);
		border: 1px solid var(--color-border, #d1d5db);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #111);
		max-width: 100%;
	}
	.hint {
		flex-basis: 100%;
		margin: 0;
		font-size: 0.85em;
		color: var(--color-text-muted, #666);
	}
	.pending {
		font-size: 0.85em;
		color: var(--color-text-muted, #666);
	}
	.btn-sm,
	.btn-link {
		min-height: var(--touch-target);
		cursor: pointer;
		border-radius: var(--radius-sm, 6px);
	}
	.btn-sm {
		padding: var(--space-1, 0.25rem) var(--space-3, 0.75rem);
		border: 1px solid var(--color-border, #d1d5db);
		background: var(--color-surface, #fff);
		color: var(--color-text, #111);
	}
	.btn-link {
		padding: var(--space-1, 0.25rem) var(--space-2, 0.5rem);
		border: none;
		background: none;
		color: var(--color-accent, #2563eb);
		text-decoration: underline;
	}
	button:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
		white-space: nowrap;
	}
</style>
