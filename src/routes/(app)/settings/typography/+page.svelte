<script lang="ts">
	import * as m from '$lib/paraglide/messages.js';
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import type { PageData } from './$types';
	import {
		FONT_PRESETS,
		FONT_PRESET_META,
		TYPE_SCALES,
		typographyPrefsToCSS,
		type TypographyPrefs,
		type FontPreset,
	} from '$lib/types/typography';
	import { toast } from '$lib/stores/toast.svelte';

	interface Props {
		data: PageData;
	}
	let { data }: Props = $props();

	// Intentional one-time initialization: local editable state seeded from server data
	let fontPreset = $state<FontPreset>(untrack(() => data.typographyPrefs.fontPreset));
	let fontSize = $state(untrack(() => data.typographyPrefs.fontSize));
	let lineHeight = $state(untrack(() => data.typographyPrefs.lineHeight));
	let measure = $state(untrack(() => data.typographyPrefs.measure));
	let letterSpacing = $state(untrack(() => data.typographyPrefs.letterSpacing));
	let typeScale = $state(untrack(() => data.typographyPrefs.typeScale));
	let saving = $state(false);
	let saved = $state(false);

	const currentPrefs = $derived<TypographyPrefs>({
		fontPreset,
		fontSize,
		lineHeight,
		measure,
		letterSpacing,
		typeScale,
	});

	const previewStyle = $derived(typographyPrefsToCSS(currentPrefs));

	async function save() {
		saving = true;
		saved = false;
		try {
			const res = await fetch('/api/users.preferences', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					fontPreset,
					fontSize,
					lineHeight,
					measure,
					letterSpacing,
					typeScale,
				}),
			});
			if (!res.ok) throw new Error('Failed to save');
			saved = true;
			setTimeout(() => {
				saved = false;
			}, 2000);
			// Apply CSS vars immediately for instant visual feedback
			const cssVars = previewStyle;
			for (const decl of cssVars.split(';')) {
				const trimmed = decl.trim();
				if (!trimmed) continue;
				const idx = trimmed.indexOf(':');
				if (idx < 0) continue;
				document.documentElement.style.setProperty(
					trimmed.slice(0, idx).trim(),
					trimmed.slice(idx + 1).trim()
				);
			}
			// Invalidate layout data so data.user.preferences reflects the saved values.
			// Without this the layout $effect would reset the CSS vars to the old values
			// on the next navigation (it reads from data.user.preferences).
			await invalidateAll();
			toast.success(m.settings_typography_toast_saved());
		} catch {
			toast.error(m.settings_typography_toast_failed());
		} finally {
			saving = false;
		}
	}
</script>

<div class="typography-page">
	<!-- Header -->
	<div class="page-header">
		<div>
			<h1>{m.settings_typography_heading()}</h1>
			<p>{m.settings_typography_desc()}</p>
		</div>
		<button
			type="button"
			class="save-btn"
			class:save-btn--saved={saved}
			onclick={save}
			disabled={saving}
		>
			{saved
				? m.settings_typography_saved()
				: saving
					? m.settings_typography_saving()
					: m.settings_typography_save()}
		</button>
	</div>

	<!-- Font presets -->
	<section>
		<h2 class="section-title">{m.settings_typography_font_preset()}</h2>
		<div class="preset-grid">
			{#each FONT_PRESETS as preset (preset)}
				{@const meta = FONT_PRESET_META[preset as FontPreset]}
				<button
					type="button"
					class="preset-card"
					class:preset-card--active={fontPreset === preset}
					onclick={() => {
						fontPreset = preset as FontPreset;
					}}
					style="--card-font: {meta.sampleFont}"
					aria-pressed={fontPreset === preset}
				>
					<span class="preset-card__name">{meta.label}</span>
					<span class="preset-card__sample">Aa fi fl — The quick brown fox.</span>
					<span class="preset-card__desc">{meta.description}</span>
				</button>
			{/each}
		</div>
	</section>

	<!-- Reading settings -->
	<section class="settings-section">
		<h2 class="section-title">{m.settings_typography_reading()}</h2>

		<!-- Font size -->
		<div class="setting-row">
			<div class="setting-control">
				<div class="setting-label">
					<span>{m.settings_typography_font_size()}</span>
					<span class="setting-value">{fontSize}px</span>
				</div>
				<input
					type="range"
					min="14"
					max="20"
					step="1"
					bind:value={fontSize}
					class="slider"
					aria-label={m.settings_typography_font_size_aria()}
				/>
				<div class="setting-range-labels"><span>14px</span><span>20px</span></div>
			</div>
			<div
				class="setting-mini-preview"
				style="font-size: {fontSize}px; font-family: var(--font-reading, var(--font-sans))"
			>
				The quick brown fox jumps.
			</div>
		</div>

		<!-- Line height -->
		<div class="setting-row">
			<div class="setting-control">
				<div class="setting-label">
					<span>{m.settings_typography_line_height()}</span>
					<span class="setting-value">{lineHeight}</span>
				</div>
				<input
					type="range"
					min="1.3"
					max="1.8"
					step="0.05"
					bind:value={lineHeight}
					class="slider"
					aria-label={m.settings_typography_line_height_aria()}
				/>
				<div class="setting-range-labels">
					<span>1.3 ({m.settings_typography_tight()})</span><span
						>1.8 ({m.settings_typography_open()})</span
					>
				</div>
			</div>
			<div
				class="setting-mini-preview"
				style="line-height: {lineHeight}; font-size: 13px; font-family: var(--font-reading, var(--font-sans))"
			>
				Orimora captures knowledge elegantly.<br />Every detail matters in fine writing.<br
				/>Precision and beauty in harmony.
			</div>
		</div>

		<!-- Measure / line length -->
		<div class="setting-row">
			<div class="setting-control">
				<div class="setting-label">
					<span>{m.settings_typography_line_length()}</span>
					<span class="setting-value">{measure}ch</span>
				</div>
				<input
					type="range"
					min="50"
					max="85"
					step="1"
					bind:value={measure}
					class="slider"
					aria-label={m.settings_typography_line_length_aria()}
				/>
				<div class="setting-range-labels">
					<span>50ch ({m.settings_typography_narrow()})</span><span
						>85ch ({m.settings_typography_wide()})</span
					>
				</div>
			</div>
			<div
				class="setting-mini-preview measure-preview"
				style="font-family: var(--font-reading, var(--font-sans))"
			>
				<div class="measure-bar" style="--measure-pct: {((measure - 50) / 35) * 100}%">
					<div class="measure-bar__fill"></div>
					<span class="measure-bar__label">{measure}ch</span>
				</div>
				<p
					class="measure-sample"
					style="font-size: 11px; line-height: 1.45; margin: 4px 0 0"
				>
					{#if measure < 60}{m.settings_typography_measure_narrow()}{:else if measure < 68}{m.settings_typography_measure_optimal()}{:else if measure < 76}{m.settings_typography_measure_wide()}{:else}{m.settings_typography_measure_very_wide()}{/if}
				</p>
			</div>
		</div>

		<!-- Letter spacing -->
		<div class="setting-row">
			<div class="setting-control">
				<div class="setting-label">
					<span>{m.settings_typography_letter_spacing()}</span>
					<span class="setting-value"
						>{letterSpacing >= 0 ? '+' : ''}{letterSpacing.toFixed(3)}em</span
					>
				</div>
				<input
					type="range"
					min="-0.02"
					max="0.05"
					step="0.005"
					bind:value={letterSpacing}
					class="slider"
					aria-label={m.settings_typography_letter_spacing_aria()}
				/>
				<div class="setting-range-labels"><span>−0.02em</span><span>+0.05em</span></div>
			</div>
			<div
				class="setting-mini-preview"
				style="letter-spacing: {letterSpacing}em; font-family: var(--font-reading, var(--font-sans))"
			>
				TYPOGRAPHY · spacing demo
			</div>
		</div>

		<!-- Type scale -->
		<div class="setting-row setting-row--select">
			<div class="setting-control">
				<div class="setting-label">
					<span>{m.settings_typography_modular_scale()}</span>
				</div>
				<select
					bind:value={typeScale}
					class="scale-select"
					aria-label={m.settings_typography_modular_scale_aria()}
				>
					{#each TYPE_SCALES as s}
						<option value={s.value}>{s.label} {s.ratio}</option>
					{/each}
				</select>
				<div class="setting-range-labels">
					<span>{m.settings_typography_scale_smaller()}</span><span
						>{m.settings_typography_scale_larger()}</span
					>
				</div>
			</div>
			<div
				class="setting-mini-preview setting-mini-preview--scale"
				style="font-family: var(--font-reading, var(--font-sans))"
			>
				{#each [4, 3, 2, 1] as exp}
					{@const expN = exp as number}
					<div
						style="font-size: {Math.round(
							typeScale ** expN * 12
						)}px; line-height: 1.2; margin-bottom: 2px; font-weight: {expN > 2
							? 600
							: 400}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis"
					>
						{(['Body', 'H3 Section', 'H2 Subtitle', 'H1 Heading'] as const)[expN - 1]}
					</div>
				{/each}
			</div>
		</div>
	</section>

	<!-- Full live preview -->
	<section class="live-preview">
		<h2
			class="section-title"
			style="padding: var(--space-3, 12px) var(--space-4, 16px); margin: 0; border-bottom: 1px solid var(--color-border, #e5e7eb)"
		>
			{m.settings_typography_live_preview()}
		</h2>
		<div class="preview-doc reading-typography" style={previewStyle}>
			<h1>The Art of Fine Typography</h1>
			<h2>Ligatures, Rhythm &amp; Proportion</h2>
			<p>
				In 1984, fine typography was the office of master craftsmen — difficult, costly, and
				beautiful. The profession of typesetting united technical skill with artistic
				sensibility. A well-set page used fi, fl, and ff ligatures naturally, with
				first-class attention to detail.
			</p>
			<p>
				Fractions like ½ and ¾ appear harmoniously in running text. Em dashes — used
				correctly — add rhythm without disrupting flow. Old-style numerals like 1, 2, 3
				blend with lowercase letters naturally.
			</p>
			<blockquote>
				<p>
					„Typography is the craft of endowing human language with a durable visual form."
					— Robert Bringhurst
				</p>
			</blockquote>
			<h3>Numbers in Tabular Context</h3>
			<p>
				Tabular figures align perfectly in columns, making numbers easy to scan at a glance:
			</p>
			<table>
				<thead>
					<tr><th>Year</th><th>Revenue</th><th>Growth</th></tr>
				</thead>
				<tbody>
					<tr><td>2022</td><td>1,234,567</td><td>+12.4 %</td></tr>
					<tr><td>2023</td><td>1,456,789</td><td>+18.0 %</td></tr>
					<tr><td>2024</td><td>1,789,012</td><td>+22.8 %</td></tr>
				</tbody>
			</table>
			<h3>Code Sample</h3>
			<pre><code
					>const greet = (name: string) => `Hello, ${'{name}'}!`;
console.log(greet('World')); // → Hello, World!</code
				></pre>
		</div>
	</section>
</div>

<style>
	.typography-page {
		max-width: 860px;
		margin: 0 auto;
		padding: var(--space-6, 24px) var(--space-4, 16px);
		display: flex;
		flex-direction: column;
		gap: var(--space-8, 32px);
	}

	.page-header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4, 16px);
	}

	.page-header h1 {
		font-size: 1.5rem;
		font-weight: 600;
		color: var(--color-text, #111);
		margin: 0;
	}

	.page-header p {
		font-size: 0.875rem;
		color: var(--color-text-secondary, #666);
		margin: 4px 0 0;
	}

	.save-btn {
		flex-shrink: 0;
		padding: 8px 20px;
		background: var(--color-accent, #6366f1);
		color: #fff;
		border: none;
		border-radius: var(--radius-md, 8px);
		font-size: 0.875rem;
		font-weight: 500;
		cursor: pointer;
		min-height: 44px;
		min-width: 100px;
		transition:
			background 0.15s,
			opacity 0.15s;
	}

	.save-btn:hover:not(:disabled) {
		background: var(--color-accent-hover, #4f46e5);
	}

	.save-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.save-btn--saved {
		background: var(--color-success, #0f9b6a) !important;
	}

	/* ── Section ── */
	.section-title {
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-secondary, #666);
		margin: 0 0 var(--space-4, 16px);
		padding-bottom: var(--space-2, 8px);
		border-bottom: 1px solid var(--color-border, #e5e7eb);
	}

	/* ── Font preset cards ── */
	.preset-grid {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: var(--space-3, 12px);
	}

	@media (min-width: 640px) {
		.preset-grid {
			grid-template-columns: repeat(4, 1fr);
		}
	}

	.preset-card {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: var(--space-4, 16px);
		border: 2px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-lg, 10px);
		background: var(--color-surface, #fff);
		cursor: pointer;
		text-align: left;
		transition:
			border-color 0.15s,
			box-shadow 0.15s;
		min-height: 44px;
	}

	.preset-card:hover {
		border-color: var(--color-accent, #6366f1);
		box-shadow: 0 0 0 3px var(--color-accent-subtle, rgba(99, 102, 241, 0.1));
	}

	.preset-card--active {
		border-color: var(--color-accent, #6366f1);
		background: var(--color-accent-subtle, rgba(99, 102, 241, 0.05));
	}

	.preset-card__name {
		font-family: var(--card-font);
		font-size: 1rem;
		font-weight: 600;
		color: var(--color-text, #111);
	}

	.preset-card__sample {
		font-family: var(--card-font);
		font-size: 0.8rem;
		color: var(--color-text-secondary, #555);
		line-height: 1.4;
	}

	.preset-card__desc {
		font-size: 0.7rem;
		color: var(--color-text-tertiary, #888);
		margin-top: 4px;
	}

	/* ── Slider rows ── */
	.settings-section {
		display: flex;
		flex-direction: column;
		gap: var(--space-5, 20px);
	}

	.setting-row {
		display: grid;
		grid-template-columns: 1fr 220px;
		gap: var(--space-4, 16px);
		align-items: center;
	}

	@media (max-width: 639px) {
		.setting-row {
			grid-template-columns: 1fr;
		}
	}

	.setting-control {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.setting-label {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		font-size: 0.875rem;
		font-weight: 500;
		color: var(--color-text, #111);
	}

	.setting-value {
		font-size: 0.8125rem;
		color: var(--color-accent, #6366f1);
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}

	.slider {
		width: 100%;
		height: 4px;
		accent-color: var(--color-accent, #6366f1);
		cursor: pointer;
	}

	.setting-range-labels {
		display: flex;
		justify-content: space-between;
		font-size: 0.6875rem;
		color: var(--color-text-tertiary, #aaa);
	}

	.scale-select {
		width: 100%;
		padding: 8px 12px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-md, 6px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #111);
		font-size: 0.875rem;
		cursor: pointer;
		min-height: 40px;
	}

	/* ── Mini previews ── */
	.setting-mini-preview {
		padding: var(--space-3, 12px);
		background: var(--color-bg-secondary, #f8f9fa);
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-md, 6px);
		color: var(--color-text, #111);
		font-size: 13px;
		line-height: 1.5;
		min-height: 56px;
		display: flex;
		align-items: center;
		overflow: hidden;
	}

	.setting-mini-preview--scale {
		flex-direction: column;
		align-items: flex-start;
	}

	/* ── Measure / line-length preview ── */
	.measure-preview {
		flex-direction: column;
		align-items: stretch;
		gap: 0;
	}

	.measure-bar {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.measure-bar__fill {
		height: 6px;
		border-radius: 3px;
		background: var(--color-accent, #6366f1);
		width: var(--measure-pct, 50%);
		min-width: 8px;
		transition: width 0.1s ease;
		flex-shrink: 0;
	}

	.measure-bar__label {
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--color-accent, #6366f1);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}

	.measure-sample {
		color: var(--color-text-secondary, #666);
	}

	/* ── Live preview panel ── */
	.live-preview {
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-lg, 10px);
		overflow: hidden;
	}

	.preview-doc {
		padding: var(--space-8, 32px) var(--space-6, 24px);
		background: var(--color-surface, #fff);
		color: var(--color-text, #111);
	}

	.preview-doc :global(h1) {
		margin: 0 0 0.5em;
		font-size: var(--text-reading-h1);
		font-family: var(--font-reading);
		line-height: 1.2;
	}

	.preview-doc :global(h2) {
		margin: 1.5em 0 0.5em;
		font-size: var(--text-reading-h2);
		font-family: var(--font-reading);
		line-height: 1.25;
	}

	.preview-doc :global(h3) {
		margin: 1.25em 0 0.4em;
		font-size: var(--text-reading-h3);
		font-family: var(--font-reading);
		line-height: 1.3;
	}

	.preview-doc :global(p) {
		margin: 0 0 1em;
		font-family: var(--font-reading);
		font-size: var(--font-base-size);
		line-height: var(--line-height-reading);
		letter-spacing: var(--letter-spacing-body);
		max-width: var(--measure);
	}

	.preview-doc :global(blockquote) {
		margin: 1.5em 0;
		padding: 0.75em 1.25em;
		border-left: 3px solid var(--color-accent, #6366f1);
		background: var(--color-bg-secondary, #f8f9fa);
		border-radius: 0 var(--radius-md, 6px) var(--radius-md, 6px) 0;
		font-style: italic;
		font-family: var(--font-reading);
	}

	.preview-doc :global(table) {
		width: 100%;
		border-collapse: collapse;
		margin: 1em 0;
		font-size: 0.9em;
		font-variant-numeric: tabular-nums;
	}

	.preview-doc :global(th),
	.preview-doc :global(td) {
		padding: 8px 12px;
		border: 1px solid var(--color-border, #e5e7eb);
		text-align: left;
	}

	.preview-doc :global(th) {
		background: var(--color-bg-secondary, #f8f9fa);
		font-weight: 600;
	}

	.preview-doc :global(pre) {
		background: var(--bg-code-block, #1e1e2e);
		color: var(--text-code, #cdd6f4);
		padding: var(--space-4, 16px);
		border-radius: var(--radius-md, 6px);
		overflow-x: auto;
		font-size: 0.875em;
		margin: 1em 0;
	}

	.preview-doc :global(code) {
		font-family: var(--font-mono);
	}
</style>
