<script lang="ts">
	import * as m from '$lib/paraglide/messages.js';
	import { theme } from '$lib/stores/theme.svelte';
	import { PALETTE_META, type Palette } from '$lib/types/theme-palette';
	import { toast } from '$lib/stores/toast.svelte';
	import type { ThemeMode as Mode } from '$lib/stores/theme.svelte';

	// The store is the canonical source after hydration (bootstrapped in the app
	// layout); the server `data` only seeds the very first SSR paint. We read the
	// store getters for the active state so the UI always mirrors what is applied.
	const schemes: { value: Mode; label: () => string }[] = [
		{ value: 'system', label: () => m.settings_theme_scheme_system() },
		{ value: 'light', label: () => m.settings_theme_scheme_light() },
		{ value: 'dark', label: () => m.settings_theme_scheme_dark() },
	];

	// Palettes offered now (custom ships in Phase 2 — PALETTE_META.comingSoon).
	const palettes: Palette[] = ['neutral', 'warm', 'cool', 'custom'];

	async function persist(patch: Record<string, unknown>) {
		try {
			const res = await fetch('/api/users.preferences', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(patch),
			});
			if (!res.ok) throw new Error('Failed to save');
		} catch {
			toast.error(m.settings_theme_toast_failed());
		}
	}

	function selectScheme(mode: Mode) {
		theme.set(mode);
		void persist({ theme: mode });
	}

	function selectPalette(p: Palette) {
		if (PALETTE_META[p].comingSoon) return;
		theme.setPalette(p);
		void persist({ palette: p });
	}
</script>

<div class="theme-page">
	<header class="page-header">
		<h1>{m.settings_theme_heading()}</h1>
		<p>{m.settings_theme_desc()}</p>
	</header>

	<!-- Brightness axis -->
	<section class="section">
		<h2 class="section__title">{m.settings_theme_scheme_title()}</h2>
		<div class="segmented" role="group" aria-label={m.settings_theme_scheme_title()}>
			{#each schemes as s (s.value)}
				<button
					type="button"
					class="segmented__btn"
					class:active={theme.mode === s.value}
					aria-pressed={theme.mode === s.value}
					onclick={() => selectScheme(s.value)}
				>
					{s.label()}
				</button>
			{/each}
		</div>
	</section>

	<!-- Tint axis -->
	<section class="section">
		<h2 class="section__title">{m.settings_theme_palette_title()}</h2>
		<div class="palette-grid">
			{#each palettes as p (p)}
				{@const meta = PALETTE_META[p]}
				<button
					type="button"
					class="palette-card"
					class:active={theme.palette === p}
					class:disabled={meta.comingSoon}
					disabled={meta.comingSoon}
					aria-pressed={theme.palette === p}
					onclick={() => selectPalette(p)}
				>
					<span class="palette-card__swatch" aria-hidden="true">
						<span class="sw" style="background:{meta.swatch.bg}"></span>
						<span class="sw" style="background:{meta.swatch.surface}"></span>
						<span class="sw sw--text" style="background:{meta.swatch.text}"></span>
						<span class="sw sw--accent"></span>
					</span>
					<span class="palette-card__body">
						<span class="palette-card__label">
							{p === 'neutral'
								? m.settings_theme_palette_neutral()
								: p === 'warm'
									? m.settings_theme_palette_warm()
									: p === 'cool'
										? m.settings_theme_palette_cool()
										: m.settings_theme_palette_custom()}
							{#if meta.comingSoon}
								<span class="badge">{m.settings_theme_coming_soon()}</span>
							{/if}
						</span>
						<span class="palette-card__desc">
							{p === 'neutral'
								? m.settings_theme_palette_neutral_desc()
								: p === 'warm'
									? m.settings_theme_palette_warm_desc()
									: p === 'cool'
										? m.settings_theme_palette_cool_desc()
										: m.settings_theme_palette_custom_desc()}
						</span>
					</span>
				</button>
			{/each}
		</div>
		<p class="hint">{m.settings_theme_accent_hint()}</p>
	</section>
</div>

<style>
	.theme-page {
		max-width: 760px;
	}

	.page-header {
		margin-bottom: var(--space-8);
	}

	.page-header h1 {
		font-size: var(--text-2xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		margin: 0 0 var(--space-2);
	}

	.page-header p {
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		margin: 0;
	}

	.section {
		margin-bottom: var(--space-8);
	}

	.section__title {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		margin: 0 0 var(--space-3);
	}

	/* Brightness segmented control */
	.segmented {
		display: inline-flex;
		padding: 3px;
		gap: 2px;
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}

	.segmented__btn {
		min-height: 36px;
		padding: 0 var(--space-4);
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--color-text-secondary);
		font-family: inherit;
		font-size: var(--text-sm);
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
	}

	.segmented__btn:hover {
		color: var(--color-text);
	}

	.segmented__btn.active {
		background: var(--color-surface-raised);
		color: var(--color-text);
		font-weight: var(--font-weight-medium);
		box-shadow: var(--shadow-xs);
	}

	.segmented__btn:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}

	/* Palette cards */
	.palette-grid {
		display: grid;
		grid-template-columns: 1fr;
		gap: var(--space-3);
	}

	@media (min-width: 480px) {
		.palette-grid {
			grid-template-columns: 1fr 1fr;
		}
	}

	.palette-card {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		background: var(--color-surface);
		text-align: left;
		cursor: pointer;
		transition:
			border-color var(--transition-fast),
			background var(--transition-fast);
	}

	.palette-card:hover:not(.disabled) {
		border-color: var(--color-border-strong);
	}

	.palette-card.active {
		border-color: var(--color-accent);
		background: var(--color-accent-subtle);
	}

	.palette-card.disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.palette-card:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.palette-card__swatch {
		display: inline-flex;
		flex-shrink: 0;
		border-radius: var(--radius-md);
		overflow: hidden;
		border: 1px solid var(--color-border);
	}

	.sw {
		width: 16px;
		height: 40px;
	}

	.sw--text {
		width: 10px;
	}

	.sw--accent {
		width: 10px;
		background: var(--color-accent);
	}

	.palette-card__body {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}

	.palette-card__label {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text);
	}

	.palette-card__desc {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.badge {
		font-size: 10px;
		font-weight: var(--font-weight-semibold);
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 1px var(--space-2);
		border-radius: var(--radius-sm);
		background: var(--color-bg-tertiary);
		color: var(--color-text-tertiary);
	}

	.hint {
		margin: var(--space-3) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
	}
</style>
