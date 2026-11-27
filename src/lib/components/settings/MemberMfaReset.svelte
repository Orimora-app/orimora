<script lang="ts">
	/**
	 * Members page: lets an admin remove a member's second factor (TOTP and
	 * backup codes) after the member lost it. The server decides who may do
	 * this (own factor of the admin, step-up, protected owner); this only asks
	 * for confirmation and explains a refusal.
	 */
	import { m } from '#lib/paraglide/messages.js';
	import { fetchWithStepUp } from '#lib/client/step-up.ts';

	interface Props {
		userId: string;
		/** Name or address shown in the confirmation. */
		name: string;
	}

	let { userId, name }: Props = $props();

	let busy = $state(false);
	// After a reset the button goes and the confirmation stays. The list is not
	// reloaded: that would drop this member's entry together with the message.
	let done = $state(false);
	let result = $state<{ type: 'success' | 'error'; text: string } | null>(null);

	function refusalText(reason: string | undefined): string {
		if (reason === 'actor_factor_required') return m.settings_members_reset_mfa_actor_factor();
		if (reason === 'owner_protected') return m.settings_members_reset_mfa_owner();
		return m.settings_members_reset_mfa_failed();
	}

	async function reset() {
		if (!window.confirm(m.settings_members_reset_mfa_confirm({ name }))) return;
		busy = true;
		result = null;
		try {
			const res = await fetchWithStepUp('/api/users.resetMfa', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ userId }),
			});
			const json = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				details?: { reason?: string };
			};
			if (res.ok && json.ok) {
				result = { type: 'success', text: m.settings_members_reset_mfa_done() };
				done = true;
			} else {
				result = { type: 'error', text: refusalText(json.details?.reason) };
			}
		} catch {
			result = { type: 'error', text: m.settings_members_reset_mfa_failed() };
		} finally {
			busy = false;
		}
	}
</script>

<span class="mfa-reset">
	{#if !done}
		<button
			type="button"
			class="btn"
			onclick={reset}
			disabled={busy}
			data-testid="member-reset-mfa"
		>
			{m.settings_members_reset_mfa_btn()}
		</button>
	{/if}
	{#if result}
		<span
			class={['msg', result.type === 'error' ? 'msg--error' : 'msg--success']}
			role={result.type === 'error' ? 'alert' : 'status'}
		>
			{result.text}
		</span>
	{/if}
</span>

<style>
	.mfa-reset {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
	}

	.btn {
		display: inline-flex;
		align-items: center;
		min-height: var(--touch-target);
		padding: 0 var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text);
		font: inherit;
		font-size: var(--text-sm);
		cursor: pointer;
	}

	.btn:hover:not(:disabled) {
		background: var(--color-bg-secondary);
	}

	.btn:disabled {
		opacity: 0.6;
		cursor: default;
	}

	.msg {
		font-size: var(--text-sm);
	}

	.msg--error {
		color: var(--color-danger);
	}

	.msg--success {
		color: var(--color-success);
	}
</style>
