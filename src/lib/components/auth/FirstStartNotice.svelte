<script lang="ts">
	/**
	 * Login page of an instance without any account: says how the first
	 * account is created instead of leaving the operator at a dead end.
	 * The address from INITIAL_ADMIN_EMAIL is never passed in, only the mode.
	 */
	import { m } from '$lib/paraglide/messages.js';

	interface Props {
		mode: 'operator_only' | 'named_address';
		/** The form just refused to mail a link because only the script may create the account. */
		linkRefused?: boolean;
	}

	let { mode, linkRefused = false }: Props = $props();

	const COMMAND = 'docker exec -it <container> node scripts/login-link.mjs you@example.com';
</script>

<section class="first-start" data-testid="login-first-start" aria-labelledby="first-start-title">
	<strong id="first-start-title">{m.login_first_start_title()}</strong>
	<p>
		{mode === 'operator_only'
			? m.login_first_start_operator_only()
			: m.login_first_start_named_address()}
	</p>
	<pre><code>{COMMAND}</code></pre>
	{#if mode === 'operator_only'}
		<p>{m.login_first_start_variable_hint()}</p>
	{/if}
	{#if linkRefused}
		<p class="refused" role="alert" data-testid="login-first-start-refused">
			{m.login_first_start_link_refused()}
		</p>
	{/if}
</section>

<style>
	.first-start {
		padding: var(--space-3) var(--space-4);
		margin-bottom: var(--space-4);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-bg-secondary);
		font-size: var(--text-sm);
		color: var(--color-text);
	}

	p {
		margin: var(--space-2) 0 0;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	pre {
		margin: var(--space-2) 0 0;
		padding: var(--space-2) var(--space-3);
		overflow-x: auto;
		border-radius: var(--radius-sm);
		background: var(--color-bg);
		border: 1px solid var(--color-border);
	}

	code {
		font-family: var(--font-mono, monospace);
		font-size: var(--text-xs);
		white-space: pre;
	}

	.refused {
		color: var(--color-danger);
	}
</style>
