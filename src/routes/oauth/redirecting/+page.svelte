<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();

	// The final hop happens client-side on purpose: `form-action` does not
	// apply to script navigations, so the downstream redirect chain (which we
	// do not control) cannot trip the CSP. Also works for custom-scheme
	// redirect_uris of native clients.
	$effect(() => {
		window.location.replace(data.target);
	});
</script>

<svelte:head>
	<title>{m.oauth_redirecting_title()}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="wrap">
	<div class="card" role="status" aria-live="polite">
		<p class="lead">{m.oauth_redirecting_lead({ app: data.clientName })}</p>
		<!-- Visible fallback doubles as the no-JS path. -->
		<a class="fallback" href={data.target} rel="noopener">{m.oauth_redirecting_link()}</a>
	</div>
</div>

<style>
	.wrap {
		display: flex;
		justify-content: center;
		align-items: center;
		min-height: 100dvh;
		padding: var(--space-4);
		background: var(--color-bg);
	}

	.card {
		width: 100%;
		max-width: 440px;
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		padding: var(--space-8);
		text-align: center;
	}

	.lead {
		margin: 0 0 var(--space-4);
		color: var(--color-text);
	}

	.fallback {
		color: var(--color-accent);
	}
</style>
