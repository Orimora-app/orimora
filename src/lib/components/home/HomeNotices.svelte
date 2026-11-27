<script lang="ts">
	/**
	 * Notices at the top of the home page that concern the account itself:
	 * a sign-in through an operator-issued link, a second factor that someone
	 * else reset, backup codes running out, and the hint to add a passkey
	 * after signing in by mail. Each is shown until dismissed.
	 */
	import { untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { apiPost } from '#lib/utils/api.ts';

	interface Props {
		operatorLogin: boolean;
		passkeyHint: boolean;
		/** Who removed the account's second factor, when someone else did. */
		mfaReset: { byAdmin: boolean; byOperator: boolean };
		/** Unused backup codes left, when the account should create new ones. */
		backupCodesLow: number | null;
	}

	let { operatorLogin, passkeyHint, mfaReset, backupCodesLow }: Props = $props();
	// Server values are the starting point; dismissing hides at once.
	let showOperatorLogin = $state(untrack(() => operatorLogin));
	let showPasskeyHint = $state(untrack(() => passkeyHint));
	let showAdminReset = $state(untrack(() => mfaReset.byAdmin));
	let showOperatorReset = $state(untrack(() => mfaReset.byOperator));
	let showBackupCodesLow = $state(untrack(() => backupCodesLow !== null));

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

	function dismissAdminReset() {
		showAdminReset = false;
		void remember({ mfaAdminResetNotice: false });
	}

	function dismissOperatorReset() {
		showOperatorReset = false;
		void remember({ mfaOperatorResetNotice: false });
	}

	function dismissBackupCodesLow() {
		showBackupCodesLow = false;
		void remember({ backupCodesLowNotice: false });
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

{#if showOperatorReset}
	<section class="notice notice--warning" role="status" data-testid="mfa-operator-reset-notice">
		<div class="text">
			<strong>{m.home_mfa_operator_reset_title()}</strong>
			<p>{m.home_mfa_operator_reset_desc()}</p>
		</div>
		<a class="action" href="/settings/security">{m.home_security_settings_action()}</a>
		<button type="button" class="dismiss" onclick={dismissOperatorReset}>
			{m.home_notice_dismiss()}
		</button>
	</section>
{/if}

{#if showAdminReset}
	<section class="notice notice--warning" role="status" data-testid="mfa-admin-reset-notice">
		<div class="text">
			<strong>{m.home_mfa_admin_reset_title()}</strong>
			<p>{m.home_mfa_admin_reset_desc()}</p>
		</div>
		<a class="action" href="/settings/security">{m.home_security_settings_action()}</a>
		<button type="button" class="dismiss" onclick={dismissAdminReset}>
			{m.home_notice_dismiss()}
		</button>
	</section>
{/if}

{#if showBackupCodesLow && backupCodesLow !== null}
	<section class="notice notice--warning" role="status" data-testid="backup-codes-low-notice">
		<div class="text">
			<strong>{m.home_backup_codes_low_title()}</strong>
			<p>{m.home_backup_codes_low_desc({ count: backupCodesLow })}</p>
		</div>
		<a class="action" href="/settings/security">{m.home_security_settings_action()}</a>
		<button type="button" class="dismiss" onclick={dismissBackupCodesLow}>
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
		min-height: var(--touch-target);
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
