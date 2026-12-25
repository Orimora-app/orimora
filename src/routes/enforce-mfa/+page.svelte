<script lang="ts">
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	let busy = $state(false);
	let error = $state<string | null>(null);

	// --- TOTP enrollment (reuses /api/mfa.* — same flow as Settings → Security) ---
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
			error = json.error ?? 'Something went wrong';
			return null;
		}
		return (json.data ?? {}) as Record<string, unknown>;
	}

	async function startTotp(): Promise<void> {
		busy = true;
		error = null;
		const d = await mfaPost('/api/mfa.enrollStart');
		if (d) enroll = { qr: d.qr as string, secret: d.secret as string };
		busy = false;
	}

	async function confirmTotp(): Promise<void> {
		busy = true;
		error = null;
		const d = await mfaPost('/api/mfa.enrollConfirm', { code: confirmCode.trim() });
		if (d) {
			// Show the backup codes once; user clicks "Continue" to enter the app.
			backupCodes = d.backupCodes as string[];
			enroll = null;
			confirmCode = '';
		}
		busy = false;
	}

	// --- Passkey enrollment ---
	async function addPasskey(): Promise<void> {
		busy = true;
		error = null;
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
				body: JSON.stringify({ response: regResp }),
			});
			if (!verifyRes.ok) {
				const err = (await verifyRes.json().catch(() => ({}))) as { error?: string };
				throw new Error(err.error ?? 'Registration failed');
			}
			// A passkey satisfies the gate — full reload so the server re-evaluates.
			finish();
		} catch (err) {
			if (err instanceof Error && err.name === 'NotAllowedError') error = null;
			else error = err instanceof Error ? err.message : 'Registration failed';
		} finally {
			busy = false;
		}
	}

	function finish(): void {
		// Full navigation (not goto) so the (app) layout gate re-checks server-side.
		window.location.href = '/home';
	}
</script>

<svelte:head>
	<title>Two-factor authentication required</title>
</svelte:head>

<main class="enforce-page">
	<div class="enforce-card">
		<h1 class="title">Two-factor authentication required</h1>
		<p class="desc">
			Your team requires a second factor before you can continue. Set up an authenticator app
			or add a passkey to <strong>{data.email}</strong>. This is a one-time step.
		</p>

		{#if error}
			<p class="msg msg--err" role="alert">{error}</p>
		{/if}

		{#if backupCodes}
			<!-- TOTP confirmed — show single-use backup codes once, then continue. -->
			<section class="step">
				<h2 class="step-title">Save your backup codes</h2>
				<p class="hint">
					Store these somewhere safe. Each code works once if you lose your authenticator.
				</p>
				<ul class="backup-codes">
					{#each backupCodes as code (code)}
						<li><code>{code}</code></li>
					{/each}
				</ul>
				<button type="button" class="btn-primary" onclick={finish}>
					I've saved them — continue
				</button>
			</section>
		{:else if enroll}
			<!-- TOTP enrolling — scan QR + confirm a code. -->
			<section class="step">
				<h2 class="step-title">Scan with your authenticator app</h2>
				<img class="qr" src={enroll.qr} alt="TOTP QR code" />
				<p class="hint">Can't scan? Enter this key manually:</p>
				<code class="secret">{enroll.secret}</code>
				<label class="field">
					<span class="field-label">Enter the 6-digit code</span>
					<input
						class="field-input"
						bind:value={confirmCode}
						inputmode="numeric"
						placeholder="123456"
						maxlength="20"
					/>
				</label>
				<button
					type="button"
					class="btn-primary"
					onclick={confirmTotp}
					disabled={busy || confirmCode.trim().length < 6}
				>
					{busy ? 'Verifying…' : 'Verify & continue'}
				</button>
			</section>
		{:else}
			<!-- Choose a method. -->
			<section class="choices">
				<button type="button" class="btn-primary" onclick={startTotp} disabled={busy}>
					Set up an authenticator app
				</button>
				<button type="button" class="btn-secondary" onclick={addPasskey} disabled={busy}>
					Add a passkey
				</button>
			</section>
		{/if}

		<form method="POST" action="/logout" class="logout-row">
			<button type="submit" class="btn-link">Log out instead</button>
		</form>
	</div>
</main>

<style>
	.enforce-page {
		min-height: 100vh;
		display: grid;
		place-items: center;
		padding: 2rem 1rem;
		background: var(--color-bg, #0b0b0f);
	}
	.enforce-card {
		width: 100%;
		max-width: 30rem;
		background: var(--color-surface, #16161d);
		border: 1px solid var(--color-border, #2a2a35);
		border-radius: 12px;
		padding: 2rem;
		color: var(--color-text, #e7e7ea);
	}
	.title {
		margin: 0 0 0.5rem;
		font-size: 1.4rem;
	}
	.desc {
		margin: 0 0 1.25rem;
		color: var(--color-text-muted, #a0a0ab);
		line-height: 1.5;
	}
	.step,
	.choices {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	.step-title {
		font-size: 1rem;
		margin: 0;
	}
	.qr {
		width: 180px;
		height: 180px;
		align-self: center;
		background: #fff;
		border-radius: 8px;
		padding: 8px;
	}
	.secret {
		display: block;
		padding: 0.5rem;
		background: var(--color-bg, #0b0b0f);
		border-radius: 6px;
		word-break: break-all;
		font-size: 0.85rem;
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}
	.field-label {
		font-size: 0.85rem;
		color: var(--color-text-muted, #a0a0ab);
	}
	.field-input {
		padding: 0.6rem 0.75rem;
		border-radius: 6px;
		border: 1px solid var(--color-border, #2a2a35);
		background: var(--color-bg, #0b0b0f);
		color: inherit;
		font-size: 1rem;
	}
	.backup-codes {
		list-style: none;
		padding: 0.75rem;
		margin: 0;
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.4rem;
		background: var(--color-bg, #0b0b0f);
		border-radius: 6px;
		font-family: monospace;
	}
	.hint {
		font-size: 0.85rem;
		color: var(--color-text-muted, #a0a0ab);
		margin: 0;
	}
	.btn-primary,
	.btn-secondary {
		padding: 0.7rem 1rem;
		border-radius: 8px;
		border: 1px solid transparent;
		font-size: 0.95rem;
		cursor: pointer;
	}
	.btn-primary {
		background: var(--color-accent, #5b8cff);
		color: var(--color-on-accent, #fff);
	}
	.btn-secondary {
		background: transparent;
		border-color: var(--color-border, #2a2a35);
		color: inherit;
	}
	.btn-primary:disabled,
	.btn-secondary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.msg--err {
		color: #ff6b6b;
		margin: 0 0 1rem;
	}
	.logout-row {
		margin-top: 1.5rem;
		text-align: center;
	}
	.btn-link {
		background: none;
		border: none;
		color: var(--color-text-muted, #a0a0ab);
		text-decoration: underline;
		cursor: pointer;
		font-size: 0.85rem;
	}
</style>
