<script lang="ts">
	import type { ActionData } from './$types';
	let { form }: { form: ActionData } = $props();
	let submitting = $state(false);
</script>

<svelte:head>
	<title>Two-factor verification</title>
</svelte:head>

<main class="auth-page">
	<div class="auth-card">
		<h1>Enter your code</h1>
		<p class="subtitle">
			Open your authenticator app and enter the 6-digit code. You can also use one of your
			backup codes.
		</p>

		{#if form?.error}
			<p class="error" role="alert">{form.error}</p>
		{/if}

		<form method="POST" onsubmit={() => (submitting = true)}>
			<input
				type="text"
				name="code"
				inputmode="numeric"
				autocomplete="one-time-code"
				placeholder="123456"
				class="code-input"
				data-testid="totp-code"
				autofocus
				required
			/>
			<button
				type="submit"
				class="btn-primary"
				data-testid="totp-submit"
				disabled={submitting}
			>
				{submitting ? 'Verifying…' : 'Verify'}
			</button>
		</form>

		<a class="back-link" href="/login">Start over</a>
	</div>
</main>

<style>
	.auth-page {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 100dvh;
		padding: var(--space-6);
		background: var(--color-bg-secondary);
	}
	.auth-card {
		width: 100%;
		max-width: 400px;
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-xl);
		padding: var(--space-10) var(--space-8);
		box-shadow: var(--shadow-md);
	}
	h1 {
		font-size: var(--text-2xl);
		margin-bottom: var(--space-2);
	}
	.subtitle {
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		margin-bottom: var(--space-6);
	}
	.error {
		padding: var(--space-3) var(--space-4);
		margin-bottom: var(--space-4);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-danger);
		background: color-mix(in srgb, var(--color-danger) 12%, transparent);
		color: var(--color-danger);
		font-size: var(--text-sm);
	}
	.code-input {
		width: 100%;
		padding: var(--space-3) var(--space-4);
		margin-bottom: var(--space-4);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font-size: var(--text-xl);
		letter-spacing: 0.2em;
		text-align: center;
		font-family: var(--font-mono, monospace);
	}
	.code-input:focus {
		outline: none;
		border-color: var(--color-accent);
		box-shadow: 0 0 0 3px var(--color-accent-subtle);
	}
	.btn-primary {
		width: 100%;
		padding: var(--space-3) var(--space-4);
		background: var(--color-accent);
		color: var(--color-text-inverse);
		border: none;
		border-radius: var(--radius-md);
		font-size: var(--text-base);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
	}
	.btn-primary:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
	.back-link {
		display: inline-block;
		margin-top: var(--space-4);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}
</style>
