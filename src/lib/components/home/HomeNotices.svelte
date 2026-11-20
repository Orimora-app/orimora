<script lang="ts">
	/**
	 * Notices at the top of the home page that concern the account itself:
	 * a sign-in through an operator-issued link, and the hint to add a passkey
	 * after signing in by mail. Each is shown until dismissed.
	 */
	import { untrack } from 'svelte';
	import { m } from '$lib/paraglide/messages.js';
	import { apiPost } from '$lib/utils/api';

	interface Props {
		operatorLogin: boolean;
		passkeyHint: boolean;
	}

	let { operatorLogin, passkeyHint }: Props = $props();
	// Server values are the starting point; dismissing hides at once.
	let showOperatorLogin = $state(untrack(() => operatorLogin));
	let showPasskeyHint = $state(untrack(() => passkeyHint));

	async function remember(patch: Record<string, boolean>) {
		try {
			await apiPost('/api/users.preferences', patch);
		} catch {
			// Offline or a failed write: the notice shows again on the next visit.
		}
	}

	function dismissOperatorLogin() {
		showOperatorLogin = false;
		void remember({ operatorLoginNotice: false });
	}

	function dismissPasskeyHint() {
		showPasskeyHint = false;
		void remember({ passkeyHintDismissed: true });
	}
</script>

{#if showOperatorLogin}
	<section class="notice notice--warning" role="status" data-testid="operator-login-notice">
		<div class="text">
			<strong>{m.home_operator_login_title()}</strong>
			<p>{m.home_operator_login_desc()}</p>
		</div>
		<button type="button" class="dismiss" onclick={dismissOperatorLogin}>
			{m.home_notice_dismiss()}
		</button>
	</section>
{/if}

{#if showPasskeyHint}
	<section class="notice" data-testid="passkey-hint">
		<div class="text">
			<strong>{m.home_passkey_hint_title()}</strong>
			<p>{m.home_passkey_hint_desc()}</p>
		</div>
		<a class="action" href="/settings/security">{m.home_passkey_hint_action()}</a>
		<button type="button" class="dismiss" onclick={dismissPasskeyHint}>
			{m.home_notice_dismiss()}
		</button>
	</section>
{/if}

<style>
	.notice {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-4);
		margin-bottom: var(--space-5);
		padding: var(--space-4);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.notice--warning {
		border-color: var(--color-warning, var(--color-border-strong));
	}

	.text {
		flex: 1 1 280px;
		min-width: 0;
	}

	strong {
		display: block;
		color: var(--color-text);
	}

	p {
		margin: var(--space-1) 0 0;
		font-size: var(--text-sm);
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.action,
	.dismiss {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		padding: 0 var(--space-4);
		border-radius: var(--radius-md);
		font: inherit;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
	}

	.action {
		background: var(--color-accent);
		color: var(--color-text-inverse);
		text-decoration: none;
	}

	.action:hover {
		background: var(--color-accent-hover);
	}

	.dismiss {
		border: 1px solid var(--color-border);
		background: transparent;
		color: var(--color-text);
	}

	.dismiss:hover {
		background: var(--color-bg-secondary);
	}
</style>
