<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { RecoveryCodeError, recoveryCodeMatches } from '#lib/client/age-key.ts';

	interface Props {
		/** Fingerprint of the public key the instance encrypts backups to. */
		fingerprint: string;
	}

	let { fingerprint }: Props = $props();

	type Outcome = 'match' | 'mismatch' | 'invalid' | 'unsupported';

	let code = $state('');
	let checking = $state(false);
	let outcome = $state<Outcome | null>(null);

	const messages: Record<Outcome, () => string> = {
		match: m.backup_enc_check_match,
		mismatch: m.backup_enc_check_mismatch,
		invalid: m.backup_enc_check_invalid,
		unsupported: m.backup_enc_check_unsupported,
	};

	/** The code is checked in the browser and is never sent anywhere (BK-L-2). */
	async function check(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		checking = true;
		try {
			outcome = (await recoveryCodeMatches(code, fingerprint)) ? 'match' : 'mismatch';
		} catch (err) {
			outcome =
				err instanceof RecoveryCodeError && err.code === 'UNSUPPORTED_BROWSER'
					? 'unsupported'
					: 'invalid';
		} finally {
			code = '';
			checking = false;
		}
	}
</script>

<form class="code-check" onsubmit={check}>
	<h3 class="code-check-title">{m.backup_enc_check_title()}</h3>
	<p class="code-check-desc">{m.backup_enc_check_desc()}</p>
	<div class="code-check-row">
		<input
			class="code-check-input"
			type="password"
			autocomplete="off"
			spellcheck="false"
			aria-label={m.backup_enc_check_label()}
			placeholder="AGE-SECRET-KEY-1…"
			bind:value={code}
		/>
		<button class="code-check-btn" type="submit" disabled={checking || code.trim() === ''}>
			{m.backup_enc_check_btn()}
		</button>
	</div>
	{#if outcome}
		<p
			class={['code-check-result', outcome === 'match' && 'code-check-result--ok']}
			role="status"
		>
			{messages[outcome]()}
		</p>
	{/if}
</form>

<style>
	.code-check {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		margin-block-start: var(--space-4);
	}

	.code-check-title {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
	}

	.code-check-desc {
		margin: 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.code-check-row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	.code-check-input {
		flex: 1 1 16rem;
		min-inline-size: 0;
		min-block-size: 44px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font: inherit;
		font-size: var(--text-sm);
	}

	.code-check-input:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}

	.code-check-btn {
		min-block-size: 44px;
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		background: var(--color-bg);
		color: var(--color-text);
		font: inherit;
		font-size: var(--text-sm);
		cursor: pointer;
	}

	.code-check-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.code-check-btn:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}

	.code-check-result {
		margin: 0;
		padding-inline-start: var(--space-3);
		border-inline-start: 3px solid var(--color-danger);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.code-check-result--ok {
		border-inline-start-color: var(--color-success);
	}
</style>
