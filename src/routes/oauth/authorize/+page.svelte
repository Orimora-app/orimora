<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();

	function scopeLabel(id: string): string {
		if (id === 'mcp:read') return m.oauth_scope_read();
		if (id === 'mcp:write') return m.oauth_scope_write();
		return id;
	}
</script>

<svelte:head>
	<title>{m.oauth_consent_page_title({ name: data.clientName })}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="consent-wrap">
	<div class="consent-card">
		<h1 class="consent-title">{m.oauth_consent_heading()}</h1>
		<p class="consent-lead">
			{m.oauth_consent_lead({ app: data.clientName, team: data.teamName })}
		</p>

		<div class="scopes">
			<p class="scopes-label">{m.oauth_consent_scopes_label()}</p>
			<ul class="scopes-list">
				{#each data.scopes as scope}
					<li>{scopeLabel(scope)}</li>
				{/each}
			</ul>
		</div>

		<!-- No use:enhance — the POST must follow the 302 to the app's redirect_uri
		     natively (it may be a custom scheme like claude://). -->
		<form method="POST" class="consent-actions">
			<input type="hidden" name="response_type" value={data.params.response_type} />
			<input type="hidden" name="client_id" value={data.params.client_id} />
			<input type="hidden" name="redirect_uri" value={data.params.redirect_uri} />
			<input type="hidden" name="code_challenge" value={data.params.code_challenge} />
			<input
				type="hidden"
				name="code_challenge_method"
				value={data.params.code_challenge_method}
			/>
			<input type="hidden" name="scope" value={data.params.scope} />
			<input type="hidden" name="state" value={data.params.state} />

			<button type="submit" formaction="?/deny" class="btn btn-secondary">
				{m.oauth_consent_deny()}
			</button>
			<button type="submit" formaction="?/approve" class="btn btn-primary">
				{m.oauth_consent_approve()}
			</button>
		</form>

		<p class="consent-foot">{m.oauth_consent_foot()}</p>
	</div>
</div>

<style>
	.consent-wrap {
		display: flex;
		justify-content: center;
		align-items: center;
		min-height: 100vh;
		padding: var(--space-4);
		background: var(--color-bg);
	}

	.consent-card {
		width: 100%;
		max-width: 440px;
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-8);
	}

	.consent-title {
		margin: 0 0 var(--space-3);
		font-size: var(--text-xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
	}

	.consent-lead {
		margin: 0 0 var(--space-5);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: var(--line-height-normal);
	}

	.scopes {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		padding: var(--space-4);
		margin-bottom: var(--space-6);
	}

	.scopes-label {
		margin: 0 0 var(--space-2);
		font-size: var(--text-xs);
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-secondary);
	}

	.scopes-list {
		margin: 0;
		padding-left: var(--space-5);
		font-size: var(--text-sm);
		color: var(--color-text);
	}

	.scopes-list li {
		margin: var(--space-1) 0;
	}

	.consent-actions {
		display: flex;
		gap: var(--space-3);
		justify-content: flex-end;
	}

	.btn {
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		border: 1px solid transparent;
		transition: filter var(--transition-fast);
	}

	.btn:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.btn-primary {
		background: var(--color-accent);
		color: var(--color-text-inverse);
	}

	.btn-primary:hover {
		filter: brightness(1.05);
	}

	.btn-secondary {
		background: transparent;
		border-color: var(--color-border);
		color: var(--color-text);
	}

	.btn-secondary:hover {
		background: var(--color-surface-hover, var(--color-bg));
	}

	.consent-foot {
		margin: var(--space-6) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		text-align: center;
	}
</style>
