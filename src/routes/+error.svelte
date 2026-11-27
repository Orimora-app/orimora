<script lang="ts">
	import { page } from '$app/state';
	import { m } from '#lib/paraglide/messages.js';

	const statusMessages: Record<number, { title: () => string; description: () => string }> = {
		400: { title: () => m.error_400_title(), description: () => m.error_400_description() },
		401: { title: () => m.error_401_title(), description: () => m.error_401_description() },
		403: { title: () => m.error_403_title(), description: () => m.error_403_description() },
		404: { title: () => m.error_404_title(), description: () => m.error_404_description() },
		429: { title: () => m.error_429_title(), description: () => m.error_429_description() },
		500: { title: () => m.error_500_title(), description: () => m.error_500_description() },
	};

	const entry = $derived(statusMessages[page.status]);
	const info = $derived({
		title: entry ? entry.title() : m.error_fallback_title(),
		description: entry
			? entry.description()
			: (page.error?.message ?? m.error_fallback_description()),
	});
</script>

<svelte:head>
	<title>{m.error_page_title({ code: String(page.status) })}</title>
</svelte:head>

<div class="error-page">
	<div class="error-content">
		<a href="/" class="error-logo" aria-label="Home">
			<svg width="40" height="40" viewBox="0 0 32 32" fill="none" aria-hidden="true">
				<rect width="32" height="32" rx="8" fill="var(--color-accent)"></rect>

				<path
					d="M8 10h16M8 16h10M8 22h13"
					stroke="white"
					stroke-width="2.5"
					stroke-linecap="round"
				></path>
			</svg>
		</a>
		<p class="status-code" aria-hidden="true">{page.status}</p>
		<h1>{info.title}</h1>
		<p class="description">{info.description}</p>

		<div class="actions">
			<a href="/" class="btn-primary">{m.error_go_home()}</a>
			<button class="btn-secondary" onclick={() => history.back()}>
				{m.error_go_back()}
			</button>
		</div>
	</div>
</div>

<style>
	.error-page {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 100dvh;
		padding: var(--space-8);
	}

	.error-content {
		text-align: center;
		max-width: 400px;
	}

	.error-logo {
		display: inline-block;
		margin-bottom: var(--space-6);
		opacity: 0.9;
		transition: opacity var(--transition-fast);
	}

	.error-logo:hover {
		opacity: 1;
	}

	.status-code {
		font-size: 80px;
		font-weight: var(--font-weight-semibold);
		color: var(--color-border-strong);
		line-height: 1;
		margin-bottom: var(--space-4);
		font-variant-numeric: tabular-nums;
	}

	h1 {
		font-size: var(--text-2xl);
		margin-bottom: var(--space-3);
	}

	.description {
		color: var(--color-text-secondary);
		font-size: var(--text-base);
		margin-bottom: var(--space-8);
	}

	.actions {
		display: flex;
		gap: var(--space-3);
		justify-content: center;
	}

	.btn-primary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		background: var(--color-accent);
		color: white;
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		text-decoration: none;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-accent-hover);
			text-decoration: none;
		}
	}

	.btn-secondary {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: var(--touch-target);
		padding: var(--space-2) var(--space-5);
		background: var(--color-bg-tertiary);
		color: var(--color-text);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		font-family: inherit;
		transition: background var(--transition-fast);

		&:hover {
			background: var(--color-bg-overlay);
		}
	}
</style>
