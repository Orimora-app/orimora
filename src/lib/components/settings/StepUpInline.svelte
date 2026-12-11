<script lang="ts">
	/**
	 * Re-verification prompt for a sensitive form action (E2.6).
	 *
	 * Offers only the factors the user has: a code field for an authenticator
	 * app, a passkey button for a passkey. With neither (the team enforces MFA
	 * and the user has no factor yet) it points to the place to set one up, since
	 * no prompt could satisfy the gate. On success it calls `onverified`; the
	 * page then sends the interrupted form again, so nothing typed is lost.
	 *
	 * Place it outside any `<form>`: it contains one.
	 */
	import { onMount } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { passkeyStepUp } from '#lib/client/step-up.ts';
	import { logger } from '#lib/logger.ts';

	const TOO_MANY_REQUESTS = 429;
	const MIN_CODE_LENGTH = 6;

	let {
		factors,
		onverified,
	}: {
		factors: { totp: boolean; passkey: boolean };
		onverified: () => void;
	} = $props();

	const uid = $props.id();

	let code = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);

	const mustEnrol = $derived(!factors.totp && !factors.passkey);

	// The prompt interrupts a form that may be further down the page: bring it
	// into view and move the focus to its first control.
	let root = $state<HTMLElement | null>(null);
	onMount(() => {
		root?.scrollIntoView({ block: 'center' });
		root?.querySelector<HTMLElement>('input, button, a')?.focus({ preventScroll: true });
	});

	async function verifyCode(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		busy = true;
		error = null;
		try {
			const res = await fetch('/api/auth.stepUp', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ code: code.trim() }),
			});
			if (res.ok) {
				code = '';
				onverified();
			} else {
				error =
					res.status === TOO_MANY_REQUESTS
						? m.stepup_rate_limited()
						: m.stepup_code_failed();
			}
		} catch (err) {
			logger.warn('Step-up request failed', { error: err });
			error = m.stepup_code_failed();
		} finally {
			busy = false;
		}
	}

	async function verifyPasskey(): Promise<void> {
		busy = true;
		error = null;
		const verified = await passkeyStepUp();
		busy = false;
		if (verified) onverified();
		else error = m.stepup_passkey_failed();
	}
</script>

<div class="stepup" role="alert" bind:this={root}>
	<p class="stepup__title">{m.stepup_title()}</p>
	{#if mustEnrol}
		<p class="stepup__desc">{m.stepup_enrol_required()}</p>
		<a class="stepup__link" href="/settings/security">{m.stepup_enrol_link()}</a>
	{:else}
		<p class="stepup__desc">{m.stepup_desc()}</p>
		{#if error}
			<p class="stepup__error">{error}</p>
		{/if}
		<div class="stepup__actions">
			{#if factors.totp}
				<form class="stepup__code" onsubmit={verifyCode}>
					<label class="stepup__label" for="{uid}-code">{m.stepup_code_label()}</label>
					<div class="stepup__row">
						<input
							id="{uid}-code"
							class="stepup__input"
							bind:value={code}
							inputmode="numeric"
							autocomplete="one-time-code"
							placeholder={m.stepup_code_placeholder()}
							maxlength="20"
						/>
						<button
							type="submit"
							class="stepup__btn stepup__btn--primary"
							disabled={busy || code.trim().length < MIN_CODE_LENGTH}
						>
							{busy ? m.stepup_btn_verifying() : m.stepup_btn_verify()}
						</button>
					</div>
				</form>
			{/if}
			{#if factors.passkey}
				<button
					type="button"
					class={['stepup__btn', !factors.totp && 'stepup__btn--primary']}
					onclick={verifyPasskey}
					disabled={busy}
				>
					{m.stepup_btn_passkey()}
				</button>
			{/if}
		</div>
	{/if}
</div>

<style>
	.stepup {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-4);
		border: 1px solid var(--color-warning);
		border-radius: var(--radius-md);
		background: var(--color-warning-subtle);
		color: var(--color-text);
	}

	.stepup__title {
		margin: 0;
		font-weight: 600;
	}

	.stepup__desc,
	.stepup__error {
		margin: 0;
		font-size: var(--text-sm);
	}

	.stepup__error {
		color: var(--color-danger);
	}

	.stepup__actions {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: var(--space-3);
	}

	.stepup__code {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		flex: 1 1 16rem;
		min-inline-size: 0;
	}

	.stepup__label {
		font-size: var(--text-sm);
	}

	.stepup__row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	.stepup__input {
		flex: 1 1 8rem;
		min-inline-size: 0;
		min-block-size: var(--touch-target);
		padding-inline: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		color: var(--color-text);
		font: inherit;
	}

	.stepup__btn,
	.stepup__link {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-block-size: var(--touch-target);
		padding-inline: var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		color: var(--color-text);
		font: inherit;
		text-decoration: none;
		cursor: pointer;
	}

	.stepup__link {
		align-self: flex-start;
	}

	.stepup__btn--primary {
		border-color: var(--color-accent);
		background: var(--color-accent);
		color: var(--color-text-inverse);
	}

	.stepup__btn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.stepup__input:focus-visible,
	.stepup__btn:focus-visible,
	.stepup__link:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
</style>
