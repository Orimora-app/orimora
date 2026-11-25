<script lang="ts">
	/**
	 * Security settings: shown while the account has an authenticator app but
	 * no passkey. A passkey signs in on its own, so it is the way back in when
	 * the app and the backup codes are lost. A hint, not a requirement.
	 */
	import { m } from '#lib/paraglide/messages.js';
</script>

<aside class="hint" data-testid="passkey-backup-hint">
	<strong>{m.settings_security_passkey_backup_title()}</strong>
	<p>{m.settings_security_passkey_backup_desc()}</p>
</aside>

<style>
	.hint {
		margin-top: var(--space-4);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg-secondary);
		font-size: var(--text-sm);
	}

	strong {
		display: block;
		color: var(--color-text);
	}

	p {
		margin: var(--space-1) 0 0;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}
</style>
