<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';
	import PasskeyBackupHint from '#lib/components/settings/PasskeyBackupHint.svelte';

	interface Props {
		data: PageData;
	}

	let { data }: Props = $props();

	let passkeys = $state(data.passkeys);
	let registering = $state(false);
	let registerError = $state<string | null>(null);
	let passkeyName = $state('');

	async function registerPasskey(): Promise<void> {
		registering = true;
		registerError = null;
		try {
			const { startRegistration } = await import('@simplewebauthn/browser');

			const optRes = await fetch('/api/passkeys.registrationOptions', { method: 'POST' });
			if (!optRes.ok) throw new Error('Could not start registration');
			const { data: optData } = (await optRes.json()) as {
				data: { options: Parameters<typeof startRegistration>[0]['optionsJSON'] };
			};

			const regResp = await startRegistration({ optionsJSON: optData.options });

			const verifyRes = await fetch('/api/passkeys.register', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					response: regResp,
					name: passkeyName.trim() || undefined,
				}),
			});
			if (!verifyRes.ok) {
				const err = (await verifyRes.json().catch(() => ({}))) as { error?: string };
				throw new Error(err.error ?? 'Registration failed');
			}

			passkeyName = '';
			await reloadPasskeys();
		} catch (err) {
			if (err instanceof Error && err.name === 'NotAllowedError') {
				registerError = null;
			} else {
				registerError = err instanceof Error ? err.message : 'Registration failed';
			}
		} finally {
			registering = false;
		}
	}

	async function deletePasskey(id: string, name: string): Promise<void> {
		if (!confirm(m.settings_security_passkey_delete_confirm({ name }))) return;
		const res = await fetch('/api/passkeys.delete', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id }),
		});
		if (res.ok) await reloadPasskeys();
	}

	async function reloadPasskeys(): Promise<void> {
		const res = await fetch('/api/passkeys.list');
		if (res.ok) {
			const json = (await res.json()) as {
				data: { passkeys: typeof passkeys };
			};
			passkeys = json.data.passkeys;
		}
	}

	function formatDate(iso: string | null): string {
		if (!iso) return '—';
		return new Date(iso).toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'short',
			year: 'numeric',
		});
	}

	// --- TOTP MFA (E2.5) ---
	let mfaEnabled = $state(data.mfa.enabled);
	let backupRemaining = $state(data.mfa.backupCodesRemaining);
	let mfaBusy = $state(false);
	let mfaError = $state<string | null>(null);
	let enroll = $state<{ qr: string; secret: string } | null>(null);
	let confirmCode = $state('');
	let backupCodes = $state<string[] | null>(null);

	async function mfaPost(path: string, body?: unknown): Promise<Record<string, unknown> | null> {
		const res = await fetch(path, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: body ? JSON.stringify(body) : undefined,
		});
		const json = (await res.json().catch(() => ({}))) as { data?: unknown; error?: string };
		if (!res.ok) {
			mfaError = json.error ?? 'Something went wrong';
			return null;
		}
		return (json.data ?? {}) as Record<string, unknown>;
	}

	async function startMfaEnroll(): Promise<void> {
		mfaBusy = true;
		mfaError = null;
		backupCodes = null;
		const d = await mfaPost('/api/mfa.enrollStart');
		if (d) enroll = { qr: d.qr as string, secret: d.secret as string };
		mfaBusy = false;
	}

	async function confirmMfaEnroll(): Promise<void> {
		mfaBusy = true;
		mfaError = null;
		const d = await mfaPost('/api/mfa.enrollConfirm', { code: confirmCode.trim() });
		if (d) {
			backupCodes = d.backupCodes as string[];
			enroll = null;
			confirmCode = '';
			mfaEnabled = true;
			backupRemaining = backupCodes.length;
		}
		mfaBusy = false;
	}

	async function disableMfa(): Promise<void> {
		const code = prompt('Enter a current authenticator or backup code to disable MFA:');
		if (!code) return;
		mfaBusy = true;
		mfaError = null;
		const d = await mfaPost('/api/mfa.disable', { code: code.trim() });
		if (d) {
			mfaEnabled = false;
			backupCodes = null;
			backupRemaining = 0;
		}
		mfaBusy = false;
	}

	async function regenerateBackup(): Promise<void> {
		const code = prompt('Enter a current authenticator or backup code:');
		if (!code) return;
		mfaBusy = true;
		mfaError = null;
		const d = await mfaPost('/api/mfa.regenerateBackupCodes', { code: code.trim() });
		if (d) {
			backupCodes = d.backupCodes as string[];
			backupRemaining = backupCodes.length;
		}
		mfaBusy = false;
	}
</script>

<svelte:head>
	<title>{m.settings_security_title()}</title>
</svelte:head>

<div class="settings-page">
	<h1 class="page-title">{m.settings_security_heading()}</h1>
	<p class="page-description">{m.settings_security_subtitle()}</p>

	<div class="card">
		<h2 class="card-title">{m.settings_security_passkeys_heading()}</h2>
		<p class="card-description">{m.settings_security_passkeys_desc()}</p>

		{#if passkeys.length > 0}
			<ul class="passkey-list" role="list">
				{#each passkeys as pk (pk.id)}
					<li class="passkey-item">
						<div class="passkey-info">
							<svg
								width="16"
								height="16"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
								class="passkey-icon"
							>
								<path
									d="M2 18v3c0 .6.4 1 1 1h4v-3h3v-3h2l1.4-1.4a6.5 6.5 0 1 0-4-4Z"
								/>
								<circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />
							</svg>
							<div class="passkey-details">
								<span class="passkey-name">{pk.name}</span>
								<span class="passkey-meta">
									{m.settings_security_passkey_created({
										date: formatDate(pk.createdAt),
									})}
									{#if pk.lastUsedAt}
										· {m.settings_security_passkey_last_used({
											date: formatDate(pk.lastUsedAt),
										})}
									{/if}
								</span>
							</div>
						</div>
						<button
							type="button"
							class="btn-danger-sm"
							onclick={() => deletePasskey(pk.id, pk.name)}
						>
							{m.settings_security_passkey_delete()}
						</button>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="empty-state">{m.settings_security_no_passkeys()}</p>
		{/if}

		<div class="register-section">
			<div class="register-row">
				<input
					type="text"
					class="field-input register-name-input"
					bind:value={passkeyName}
					placeholder={m.settings_security_passkey_name_placeholder()}
					maxlength="100"
				/>
				<button
					type="button"
					class="btn-primary"
					onclick={registerPasskey}
					disabled={registering}
				>
					{registering
						? m.settings_security_passkey_registering()
						: m.settings_security_passkey_add()}
				</button>
			</div>
			{#if registerError}
				<p class="form-msg form-msg--error" role="alert">{registerError}</p>
			{/if}
		</div>
	</div>

	<div class="card mfa-card">
		<h2 class="card-title">
			Authenticator app (TOTP)
			{#if mfaEnabled}<span class="badge badge--on">Enabled</span>{/if}
		</h2>
		<p class="card-description">
			Add a time-based one-time code from an authenticator app (Google Authenticator,
			1Password, Aegis…) as a second factor for magic-link sign-in.
		</p>

		{#if mfaError}
			<p class="form-msg form-msg--error" role="alert">{mfaError}</p>
		{/if}

		{#if backupCodes}
			<div class="backup-box" role="status">
				<p class="backup-title">Save your backup codes — they are shown only once:</p>
				<ul class="backup-list">
					{#each backupCodes as code (code)}
						<li><code>{code}</code></li>
					{/each}
				</ul>
				<button type="button" class="btn-primary" onclick={() => (backupCodes = null)}>
					I've saved them
				</button>
			</div>
		{:else if enroll}
			<div class="enroll-box">
				<img class="qr" src={enroll.qr} alt="TOTP QR code" width="200" height="200" />
				<p class="manual">
					Or enter this key manually: <code>{enroll.secret}</code>
				</p>
				<div class="register-row">
					<input
						type="text"
						inputmode="numeric"
						class="field-input register-name-input"
						bind:value={confirmCode}
						placeholder="6-digit code"
						maxlength="6"
					/>
					<button
						type="button"
						class="btn-primary"
						onclick={confirmMfaEnroll}
						disabled={mfaBusy || confirmCode.trim().length < 6}
					>
						{mfaBusy ? 'Verifying…' : 'Verify & enable'}
					</button>
				</div>
				<button type="button" class="btn-text" onclick={() => (enroll = null)}>
					Cancel
				</button>
			</div>
		{:else if mfaEnabled}
			<div class="mfa-actions">
				<span class="mfa-meta">{backupRemaining} backup codes remaining</span>
				<div class="register-row">
					<button
						type="button"
						class="btn-sm"
						onclick={regenerateBackup}
						disabled={mfaBusy}
					>
						Regenerate backup codes
					</button>
					<button
						type="button"
						class="btn-danger-sm"
						onclick={disableMfa}
						disabled={mfaBusy}
					>
						Disable
					</button>
				</div>
			</div>
		{:else}
			<button type="button" class="btn-primary" onclick={startMfaEnroll} disabled={mfaBusy}>
				{mfaBusy ? 'Starting…' : 'Set up authenticator app'}
			</button>
		{/if}
		{#if mfaEnabled && passkeys.length === 0}<PasskeyBackupHint />{/if}
	</div>
</div>

<style>
	.settings-page {
		max-width: 640px;
	}

	.page-title {
		font-size: var(--text-2xl);
		margin-bottom: var(--space-2);
	}

	.page-description {
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		margin-bottom: var(--space-8);
	}

	.card {
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-6);
	}

	.card-title {
		font-size: var(--text-lg);
		margin-bottom: var(--space-1);
	}

	.card-description {
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		margin-bottom: var(--space-6);
	}

	.passkey-list {
		list-style: none;
		padding: 0;
		margin: 0 0 var(--space-6);
	}

	.passkey-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-4);
		padding: var(--space-3) 0;
		border-bottom: 1px solid var(--color-border);
	}

	.passkey-item:last-child {
		border-bottom: none;
	}

	.passkey-info {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-width: 0;
	}

	.passkey-icon {
		flex-shrink: 0;
		color: var(--color-text-secondary);
	}

	.passkey-details {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.passkey-name {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.passkey-meta {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}

	.btn-danger-sm {
		flex-shrink: 0;
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-danger, #ef4444);
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--color-danger, #ef4444);
		font-size: var(--text-xs);
		font-weight: var(--font-weight-medium);
		font-family: inherit;
		cursor: pointer;
		min-height: 32px;
		transition: background 0.1s;
	}

	.btn-danger-sm:hover {
		background: rgba(239, 68, 68, 0.08);
	}

	.empty-state {
		color: var(--color-text-tertiary);
		font-size: var(--text-sm);
		margin-bottom: var(--space-6);
	}

	.register-section {
		margin-top: var(--space-4);
	}

	.register-row {
		display: flex;
		gap: var(--space-3);
		flex-wrap: wrap;
	}

	.register-name-input {
		flex: 1;
		min-width: 180px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-family: inherit;
	}

	.register-name-input:focus {
		outline: none;
		border-color: var(--color-accent);
		box-shadow: 0 0 0 3px var(--color-accent-subtle, rgba(59, 130, 246, 0.15));
	}

	.btn-primary {
		padding: var(--space-2) var(--space-4);
		background: var(--color-accent);
		color: white;
		border: none;
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		min-height: var(--touch-target);
		transition: background var(--transition-fast);
		white-space: nowrap;
	}

	.btn-primary:hover:not(:disabled) {
		background: var(--color-accent-hover, color-mix(in srgb, var(--color-accent) 80%, black));
	}

	.btn-primary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.form-msg {
		font-size: var(--text-xs);
		margin-top: var(--space-2);
	}

	.form-msg--error {
		color: var(--color-danger);
	}

	.mfa-card {
		margin-top: var(--space-4);
	}
	.badge {
		display: inline-block;
		margin-left: var(--space-2);
		padding: 0 var(--space-2);
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
		border: 1px solid var(--color-border);
		vertical-align: middle;
	}
	.badge--on {
		color: var(--color-success);
		border-color: var(--color-success);
	}
	.enroll-box {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.qr {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: white;
		padding: var(--space-2);
		align-self: flex-start;
	}
	.manual {
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
	.manual code,
	.backup-list code {
		font-family: var(--font-mono, monospace);
		background: var(--color-bg);
		padding: 0 var(--space-1);
		border-radius: var(--radius-sm);
	}
	.backup-box {
		border: 1px solid var(--color-accent);
		border-radius: var(--radius-md);
		padding: var(--space-4);
	}
	.backup-title {
		margin: 0 0 var(--space-3);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
	}
	.backup-list {
		list-style: none;
		margin: 0 0 var(--space-4);
		padding: 0;
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: var(--space-2);
		font-size: var(--text-sm);
	}
	.mfa-actions {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.mfa-meta {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}
	.btn-sm {
		padding: var(--space-1) var(--space-3);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-xs);
		font-family: inherit;
		cursor: pointer;
		min-height: 32px;
	}
	.btn-text {
		align-self: flex-start;
		background: none;
		border: none;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		cursor: pointer;
		text-decoration: underline;
		padding: 0;
	}
</style>
