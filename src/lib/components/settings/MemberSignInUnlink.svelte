<script lang="ts">
	/**
	 * Members page: lets an admin remove a member's links to external sign-in
	 * providers, after a sign-in was refused because the member has a new
	 * account at the provider. The server decides who may do this (step-up,
	 * protected owner); this only asks for confirmation and explains a refusal.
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
	// After the removal the button goes and the confirmation stays.
	let done = $state(false);
	let result = $state<{ type: 'success' | 'error'; text: string } | null>(null);

	async function unlink() {
		if (!window.confirm(m.settings_members_unlink_sign_in_confirm({ name }))) return;
		busy = true;
		result = null;
		try {
			const res = await fetchWithStepUp('/api/users.unlinkSignIn', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ userId }),
			});
			const json = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				details?: { reason?: string };
			};
			if (res.ok && json.ok) {
				result = { type: 'success', text: m.settings_members_unlink_sign_in_done() };
				done = true;
			} else {
				result = {
					type: 'error',
					text:
						json.details?.reason === 'owner_protected'
							? m.settings_members_unlink_sign_in_owner()
							: m.settings_members_unlink_sign_in_failed(),
				};
			}
		} catch {
			result = { type: 'error', text: m.settings_members_unlink_sign_in_failed() };
		} finally {
			busy = false;
		}
	}
</script>

<span class="sign-in-unlink">
	{#if !done}
		<button
			type="button"
			class="btn"
			onclick={unlink}
			disabled={busy}
			data-testid="member-unlink-sign-in"
		>
			{m.settings_members_unlink_sign_in_btn()}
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
	.sign-in-unlink {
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
