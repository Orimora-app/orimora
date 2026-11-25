<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';

	export type RevisionInlinePart = { kind: 'equal' | 'add' | 'remove'; text: string };

	type DiffViewMode = 'inline' | 'split';

	interface Props {
		parts: RevisionInlinePart[];
		/** Short label for the "before" / "after" side (e.g. "v3", a checkpoint name). */
		fromLabel: string;
		toLabel: string;
		fromAuthor?: string | null;
		fromDate?: string | null;
		toAuthor?: string | null;
		toDate?: string | null;
		onclose?: () => void;
	}

	let {
		parts,
		fromLabel,
		toLabel,
		fromAuthor = null,
		fromDate = null,
		toAuthor = null,
		toDate = null,
		onclose,
	}: Props = $props();

	const VIEWMODE_KEY = 'revision-diff-view-mode';

	function loadViewMode(): DiffViewMode {
		if (typeof localStorage === 'undefined') return 'inline';
		const stored = localStorage.getItem(VIEWMODE_KEY);
		return stored === 'split' ? 'split' : 'inline';
	}

	let viewMode = $state<DiffViewMode>(loadViewMode());

	$effect(() => {
		if (typeof localStorage !== 'undefined') {
			localStorage.setItem(VIEWMODE_KEY, viewMode);
		}
	});

	let md: { render: (s: string) => string } | null = null;

	async function getMd() {
		if (md) return md;
		const MarkdownIt = (await import('markdown-it')).default;
		md = new MarkdownIt({ html: false, linkify: true, typographer: true });
		return md;
	}

	/**
	 * Unicode Private Use Area markers that survive markdown-it rendering.
	 * After rendering, they are replaced with proper HTML `<ins>`/`<del>` tags.
	 */
	const M = {
		delStart: '\uE000',
		delEnd: '\uE001',
		insStart: '\uE002',
		insEnd: '\uE003',
	} as const;

	/**
	 * Strip PUA marker codepoints from user-supplied diff text before we wrap
	 * it in our own markers (closes F-14-004). Without this, content that
	 * legitimately contains `\uE000`-`\uE003` (rare but possible via paste or
	 * fonts that map to PUA) would be mistaken for diff annotations and turn
	 * into spurious `<del>`/`<ins>` tags after `replaceMarkers`. Not an XSS
	 * vector — `MarkdownIt({ html: false })` blocks raw HTML — but a real
	 * functional bug in the diff view.
	 */
	const PUA_MARKERS = /[\uE000-\uE003]/g;
	function stripMarkers(s: string): string {
		return s.replace(PUA_MARKERS, '');
	}

	function replaceMarkers(html: string): string {
		return html
			.replaceAll(M.delStart, '<del class="diff-del">')
			.replaceAll(M.delEnd, '</del>')
			.replaceAll(M.insStart, '<ins class="diff-ins">')
			.replaceAll(M.insEnd, '</ins>');
	}

	/**
	 * Reconstructs markdown from diff parts with Unicode markers around changes.
	 * - 'inline': includes both additions and removals (full annotated view)
	 * - 'from':   equal + removed text only (old version with removals highlighted)
	 * - 'to':     equal + added text only (new version with additions highlighted)
	 */
	function buildAnnotatedMarkdown(
		diffParts: RevisionInlinePart[],
		mode: 'inline' | 'from' | 'to'
	): string {
		let out = '';
		for (const p of diffParts) {
			const text = stripMarkers(p.text);
			if (p.kind === 'equal') {
				out += text;
			} else if (p.kind === 'add') {
				if (mode === 'from') continue;
				out += M.insStart + text + M.insEnd;
			} else {
				if (mode === 'to') continue;
				out += M.delStart + text + M.delEnd;
			}
		}
		return out;
	}

	function escapeHtml(s: string): string {
		return s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
	}

	/**
	 * Escaped plain-text fallback when markdown-it rendering fails — keeps the diff
	 * readable (with add/remove highlighting) instead of leaving a permanent spinner.
	 */
	function plainFallback(
		diffParts: RevisionInlinePart[],
		mode: 'inline' | 'from' | 'to'
	): string {
		let out = '';
		for (const p of diffParts) {
			const t = escapeHtml(stripMarkers(p.text));
			if (p.kind === 'equal') out += t;
			else if (p.kind === 'add') {
				if (mode !== 'from') out += `<ins class="diff-ins">${t}</ins>`;
			} else if (mode !== 'to') out += `<del class="diff-del">${t}</del>`;
		}
		return out;
	}

	let annotatedInlineHtml = $state('');
	let annotatedFromHtml = $state('');
	let annotatedToHtml = $state('');
	let renderReady = $state(false);

	$effect(() => {
		const p = parts;
		if (p.length === 0) {
			annotatedInlineHtml = '';
			annotatedFromHtml = '';
			annotatedToHtml = '';
			renderReady = true;
			return;
		}

		let cancelled = false;
		renderReady = false;

		(async () => {
			try {
				const renderer = await getMd();
				if (cancelled) return;
				annotatedInlineHtml = replaceMarkers(
					renderer.render(buildAnnotatedMarkdown(p, 'inline'))
				);
				annotatedFromHtml = replaceMarkers(
					renderer.render(buildAnnotatedMarkdown(p, 'from'))
				);
				annotatedToHtml = replaceMarkers(renderer.render(buildAnnotatedMarkdown(p, 'to')));
			} catch {
				if (cancelled) return;
				// Rendering failed — degrade to an escaped plain-text diff (never a
				// permanent spinner). Highlighting is preserved via the ins/del spans.
				annotatedInlineHtml = plainFallback(p, 'inline');
				annotatedFromHtml = plainFallback(p, 'from');
				annotatedToHtml = plainFallback(p, 'to');
			} finally {
				if (!cancelled) renderReady = true;
			}
		})();

		return () => {
			cancelled = true;
		};
	});

	function countWords(text: string): number {
		return text.trim().split(/\s+/).filter(Boolean).length;
	}

	const diffStats = $derived.by(() => {
		let added = 0;
		let removed = 0;
		let unchanged = 0;
		for (const p of parts) {
			const words = countWords(p.text);
			if (p.kind === 'add') added += words;
			else if (p.kind === 'remove') removed += words;
			else unchanged += words;
		}
		return { added, removed, unchanged };
	});

	function formatDate(iso: string | null | undefined): string {
		if (!iso) return '';
		const d = new Date(iso);
		return d.toLocaleString(undefined, {
			day: 'numeric',
			month: 'short',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
		});
	}
</script>

<div class="revision-diff-root">
	<!-- Banner -->
	<div class="revision-diff-banner" role="status">
		<!-- Row 1: Version info + close button -->
		<div class="revision-diff-banner__row1">
			<div class="revision-diff-banner__meta-block">
				<span class="revision-diff-banner__label">{m.diff_comparing()}</span>
				<span class="revision-diff-banner__versions">
					<span class="revision-diff-banner__rev">
						<span class="revision-diff-banner__rev-num">{fromLabel}</span>
						{#if fromAuthor}<span class="revision-diff-banner__rev-author"
								>{fromAuthor}</span
							>{/if}
						{#if fromDate}<span class="revision-diff-banner__rev-time"
								>{formatDate(fromDate)}</span
							>{/if}
					</span>
					<span class="revision-diff-banner__arrow" aria-hidden="true">
						<svg
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							aria-hidden="true"
						>
							<path d="M5 12h14M12 5l7 7-7 7" />
						</svg>
					</span>
					<span class="revision-diff-banner__rev">
						<span
							class="revision-diff-banner__rev-num revision-diff-banner__rev-num--current"
							>{toLabel}</span
						>
						<span class="revision-diff-banner__rev-current-badge"
							>{m.diff_badge_current()}</span
						>
						{#if toAuthor}<span class="revision-diff-banner__rev-author"
								>{toAuthor}</span
							>{/if}
						{#if toDate}<span class="revision-diff-banner__rev-time"
								>{formatDate(toDate)}</span
							>{/if}
					</span>
				</span>
			</div>
			<button
				type="button"
				class="revision-diff-close-btn"
				onclick={onclose}
				aria-label={m.diff_exit_label()}
				title={m.diff_exit_label()}
			>
				<svg
					width="14"
					height="14"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					aria-hidden="true"
				>
					<path d="M18 6 6 18M6 6l12 12" />
				</svg>
				{m.diff_exit()}
			</button>
		</div>

		<!-- Row 2: View toggle + legend + stats -->
		<div class="revision-diff-banner__row2">
			<div class="revision-diff-view-toggle" role="tablist" aria-label={m.diff_view_toggle()}>
				<button
					type="button"
					class="revision-diff-view-toggle__btn"
					class:revision-diff-view-toggle__btn--active={viewMode === 'inline'}
					role="tab"
					aria-selected={viewMode === 'inline'}
					onclick={() => (viewMode = 'inline')}
				>
					{m.diff_view_inline()}
				</button>
				<button
					type="button"
					class="revision-diff-view-toggle__btn"
					class:revision-diff-view-toggle__btn--active={viewMode === 'split'}
					role="tab"
					aria-selected={viewMode === 'split'}
					onclick={() => (viewMode = 'split')}
				>
					{m.diff_view_split()}
				</button>
			</div>

			<div class="revision-diff-banner__legend">
				<span class="revision-diff-banner__legend-item">
					<span
						class="revision-diff-banner__legend-swatch revision-diff-banner__legend-swatch--add"
					></span>
					{m.diff_legend_added()}
				</span>
				<span class="revision-diff-banner__legend-item">
					<span
						class="revision-diff-banner__legend-swatch revision-diff-banner__legend-swatch--remove"
					></span>
					{m.diff_legend_removed()}
				</span>
				{#if diffStats.added > 0 || diffStats.removed > 0}
					<span class="revision-diff-banner__stats">
						{#if diffStats.added > 0}
							<span class="revision-diff-stat revision-diff-stat--add"
								>+{diffStats.added}</span
							>
						{/if}
						{#if diffStats.removed > 0}
							<span class="revision-diff-stat revision-diff-stat--remove"
								>−{diffStats.removed}</span
							>
						{/if}
						<span class="revision-diff-stat revision-diff-stat--label"
							>{m.diff_stats_words()}</span
						>
					</span>
				{/if}
			</div>
		</div>
	</div>

	<!-- Inline view -->
	{#if viewMode === 'inline'}
		<div class="revision-diff-body" role="region" aria-label={m.diff_inline_region()}>
			{#if parts.length === 0}
				<p class="revision-diff-empty">{m.diff_no_changes()}</p>
			{:else if !renderReady}
				<div class="revision-diff-loading">
					<div
						class="revision-diff-spinner"
						aria-label={m.doc_diff_loading_label()}
					></div>
				</div>
			{:else}
				<div class="revision-diff-rendered">
					{@html annotatedInlineHtml}
				</div>
			{/if}
		</div>

		<!-- Split view -->
	{:else}
		<div class="revision-diff-split" role="region" aria-label={m.diff_split_region()}>
			<article class="revision-diff-split__col" aria-label={m.diff_older_version()}>
				<header class="revision-diff-split__head">
					<span class="revision-diff-split__head-rev">{fromLabel}</span>
					{#if fromAuthor}
						<span class="revision-diff-split__head-author">{fromAuthor}</span>
					{/if}
					{#if fromDate}
						<time class="revision-diff-split__head-time" datetime={fromDate}
							>{formatDate(fromDate)}</time
						>
					{/if}
				</header>
				<div class="revision-diff-split__body">
					{#if !renderReady}
						<div class="revision-diff-loading">
							<div
								class="revision-diff-spinner"
								aria-label={m.doc_diff_loading_label()}
							></div>
						</div>
					{:else if !annotatedFromHtml.trim()}
						<p class="revision-diff-empty">{m.diff_empty_doc()}</p>
					{:else}
						<div class="revision-diff-rendered">
							{@html annotatedFromHtml}
						</div>
					{/if}
				</div>
			</article>
			<article
				class="revision-diff-split__col revision-diff-split__col--current"
				aria-label={m.diff_current_version()}
			>
				<header class="revision-diff-split__head revision-diff-split__head--current">
					<span class="revision-diff-split__head-rev">{toLabel}</span>
					<span class="revision-diff-split__head-badge">{m.diff_current_version()}</span>
					{#if toAuthor}
						<span class="revision-diff-split__head-author">{toAuthor}</span>
					{/if}
					{#if toDate}
						<time class="revision-diff-split__head-time" datetime={toDate}
							>{formatDate(toDate)}</time
						>
					{/if}
				</header>
				<div class="revision-diff-split__body">
					{#if !renderReady}
						<div class="revision-diff-loading">
							<div
								class="revision-diff-spinner"
								aria-label={m.doc_diff_loading_label()}
							></div>
						</div>
					{:else if !annotatedToHtml.trim()}
						<p class="revision-diff-empty">{m.diff_empty_doc()}</p>
					{:else}
						<div class="revision-diff-rendered">
							{@html annotatedToHtml}
						</div>
					{/if}
				</div>
			</article>
		</div>
	{/if}
</div>

<style>
	.revision-diff-root {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		width: 100%;
	}

	/* ── Banner ── */
	.revision-diff-banner {
		position: sticky;
		top: var(--editor-sticky-top, 0);
		z-index: 4;
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2, 8px);
		padding: var(--space-3, 12px) var(--space-4, 16px);
		border-bottom: 1px solid var(--color-border, #e8ebed);
		background: var(--color-bg-secondary, #f8f9fa);
	}

	/* Row 1: Version info left, close button right */
	.revision-diff-banner__row1 {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-3, 12px);
	}

	.revision-diff-banner__meta-block {
		display: flex;
		flex-direction: column;
		gap: var(--space-1, 4px);
		min-width: 0;
		flex: 1;
	}

	.revision-diff-banner__label {
		font-size: var(--text-xs, 11px);
		font-weight: var(--font-weight-semibold, 600);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary, #718096);
	}

	.revision-diff-banner__versions {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		flex-wrap: wrap;
	}

	.revision-diff-banner__rev {
		display: flex;
		align-items: center;
		gap: var(--space-1, 4px);
		flex-wrap: wrap;
	}

	.revision-diff-banner__rev-num {
		font-size: var(--text-sm, 13px);
		font-weight: var(--font-weight-semibold, 600);
		color: var(--color-text);
	}

	.revision-diff-banner__rev-num--current {
		color: var(--color-accent, #3b82f6);
	}

	.revision-diff-banner__rev-current-badge {
		font-size: 10px;
		font-weight: 600;
		color: var(--color-accent);
		background: var(--color-accent-subtle, rgba(59, 130, 246, 0.1));
		padding: 1px 5px;
		border-radius: 10px;
		border: 1px solid var(--color-accent-subtle);
	}

	.revision-diff-banner__rev-author {
		font-size: var(--text-xs, 11px);
		color: var(--color-text-secondary, #4a5568);
	}

	.revision-diff-banner__rev-time {
		font-size: var(--text-xs, 11px);
		color: var(--color-text-tertiary, #718096);
	}

	.revision-diff-banner__arrow {
		color: var(--color-text-tertiary);
		flex-shrink: 0;
	}

	/* Row 2: Toggle + legend + stats */
	.revision-diff-banner__row2 {
		display: flex;
		align-items: center;
		gap: var(--space-3, 12px);
		flex-wrap: wrap;
	}

	.revision-diff-banner__legend {
		display: flex;
		gap: var(--space-3, 12px);
		align-items: center;
		flex-wrap: wrap;
	}

	.revision-diff-banner__legend-item {
		display: flex;
		align-items: center;
		gap: var(--space-1, 4px);
		font-size: var(--text-xs, 11px);
		color: var(--color-text-secondary);
	}

	.revision-diff-banner__legend-swatch {
		width: 10px;
		height: 10px;
		border-radius: 2px;
		flex-shrink: 0;
	}

	.revision-diff-banner__legend-swatch--add {
		background: color-mix(in srgb, var(--color-success, #0f9b6a) 38%, transparent);
		outline: 1px solid color-mix(in srgb, var(--color-success, #0f9b6a) 45%, transparent);
	}

	.revision-diff-banner__legend-swatch--remove {
		background: color-mix(in srgb, var(--color-danger, #d83737) 32%, transparent);
		outline: 1px solid color-mix(in srgb, var(--color-danger, #d83737) 40%, transparent);
	}

	.revision-diff-banner__stats {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		padding-left: var(--space-3, 12px);
		border-left: 1px solid var(--color-border, #e8ebed);
	}

	.revision-diff-stat {
		font-size: var(--text-xs, 11px);
		font-weight: var(--font-weight-semibold, 600);
		font-variant-numeric: tabular-nums;
	}

	.revision-diff-stat--add {
		color: var(--color-success, #0f9b6a);
	}
	.revision-diff-stat--remove {
		color: var(--color-danger, #d83737);
	}

	.revision-diff-stat--label {
		font-weight: var(--font-weight-normal, 400);
		color: var(--color-text-tertiary, #718096);
	}

	/* View toggle */
	.revision-diff-view-toggle {
		display: flex;
		gap: 2px;
		flex-shrink: 0;
		padding: 2px;
		border-radius: var(--radius-md, 8px);
		background: var(--color-bg-tertiary, #eef0f2);
	}

	.revision-diff-view-toggle__btn {
		min-height: 30px;
		min-width: 44px;
		padding: 0 var(--space-3, 12px);
		border: none;
		border-radius: var(--radius-sm, 6px);
		background: transparent;
		font-size: var(--text-xs, 12px);
		font-weight: var(--font-weight-medium, 500);
		color: var(--color-text-secondary);
		cursor: pointer;
		font-family: inherit;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
	}

	.revision-diff-view-toggle__btn:hover {
		color: var(--color-text);
	}

	.revision-diff-view-toggle__btn--active {
		background: var(--color-surface, #fff);
		color: var(--color-text);
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
	}

	/* Close button */
	.revision-diff-close-btn {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1, 4px);
		min-height: 32px;
		padding: 0 var(--space-3, 12px);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-surface);
		font-size: var(--text-xs, 12px);
		font-weight: var(--font-weight-medium, 500);
		color: var(--color-text-secondary);
		cursor: pointer;
		font-family: inherit;
		transition:
			background var(--transition-fast),
			color var(--transition-fast);
		white-space: nowrap;
	}

	.revision-diff-close-btn:hover {
		background: var(--color-bg-secondary);
		color: var(--color-text);
	}

	/* ── Loading / spinner ── */
	.revision-diff-loading {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: var(--space-8, 48px);
	}

	.revision-diff-spinner {
		width: 20px;
		height: 20px;
		border: 2px solid var(--color-border);
		border-top-color: var(--color-accent);
		border-radius: 50%;
		animation: diff-spin 0.6s linear infinite;
	}

	@keyframes diff-spin {
		to {
			transform: rotate(360deg);
		}
	}

	/* ── Inline body ── */
	.revision-diff-body {
		flex: 1;
		min-height: 12rem;
		overflow: auto;
		-webkit-overflow-scrolling: touch;
		padding: var(--space-8, 48px) var(--space-8, 48px) var(--space-12, 64px);
	}

	/* ── Split view ── */
	.revision-diff-split {
		flex: 1;
		display: grid;
		grid-template-columns: 1fr;
		gap: 0;
		min-height: 12rem;
		min-width: 0;
	}

	@media (min-width: 768px) {
		.revision-diff-split {
			grid-template-columns: 1fr 1fr;
		}
		.revision-diff-split__col:first-child {
			border-right: 1px solid var(--color-border, #e8ebed);
		}
	}

	.revision-diff-split__col {
		display: flex;
		flex-direction: column;
		min-height: 0;
		min-width: 0;
	}

	.revision-diff-split__col + .revision-diff-split__col {
		border-top: 1px solid var(--color-border, #e8ebed);
	}

	@media (min-width: 768px) {
		.revision-diff-split__col + .revision-diff-split__col {
			border-top: none;
		}
	}

	.revision-diff-split__head {
		flex-shrink: 0;
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: var(--space-2, 8px);
		padding: var(--space-2, 8px) var(--space-4, 16px);
		border-bottom: 1px solid var(--color-border, #e8ebed);
		background: var(--color-bg-secondary, #f8f9fa);
	}

	.revision-diff-split__head--current {
		background: color-mix(in srgb, var(--color-accent, #3b82f6) 5%, var(--color-bg-secondary));
	}

	.revision-diff-split__head-rev {
		font-size: var(--text-sm, 13px);
		font-weight: var(--font-weight-semibold, 600);
		color: var(--color-text);
	}

	.revision-diff-split__head-badge {
		font-size: 10px;
		font-weight: 600;
		color: var(--color-accent);
		background: var(--color-accent-subtle);
		padding: 1px 5px;
		border-radius: 10px;
		border: 1px solid var(--color-accent-subtle);
	}

	.revision-diff-split__head-author {
		font-size: var(--text-xs, 11px);
		color: var(--color-text-secondary);
	}

	.revision-diff-split__head-time {
		font-size: var(--text-xs, 11px);
		color: var(--color-text-tertiary);
		margin-left: auto;
	}

	.revision-diff-split__body {
		flex: 1;
		min-height: 8rem;
		overflow: auto;
		-webkit-overflow-scrolling: touch;
		padding: var(--space-6, 24px) var(--space-6, 24px) var(--space-8, 32px);
	}

	/* ── Rendered markdown prose ── */
	.revision-diff-rendered {
		font-size: 16px;
		line-height: 1.7;
		color: var(--color-text);
		font-family: var(--font-sans, inherit);
		word-break: break-word;
	}

	/* Added / removed spans (inserted via {@html}, so addressed with :global).
	   Based on the theme tokens via color-mix, so they adapt to dark mode without
	   a separate rule. */
	.revision-diff-rendered :global(ins.diff-ins) {
		text-decoration: none;
		background: color-mix(in srgb, var(--color-success) 22%, transparent);
		border-bottom: 2px solid color-mix(in srgb, var(--color-success) 50%, transparent);
		border-radius: 2px;
		padding: 0.06em 0.15em;
	}

	.revision-diff-rendered :global(del.diff-del) {
		text-decoration: line-through;
		text-decoration-thickness: 1.5px;
		text-decoration-color: color-mix(in srgb, var(--color-danger) 55%, var(--color-text));
		background: color-mix(in srgb, var(--color-danger) 18%, transparent);
		border-radius: 2px;
		padding: 0.06em 0.15em;
		opacity: 0.8;
	}

	.revision-diff-rendered :global(h1),
	.revision-diff-rendered :global(h2),
	.revision-diff-rendered :global(h3),
	.revision-diff-rendered :global(h4),
	.revision-diff-rendered :global(h5),
	.revision-diff-rendered :global(h6) {
		font-weight: var(--font-weight-semibold, 600);
		line-height: 1.3;
		margin: 1.4em 0 0.5em;
		color: var(--color-text);
	}

	.revision-diff-rendered :global(h1) {
		font-size: 1.75em;
	}
	.revision-diff-rendered :global(h2) {
		font-size: 1.4em;
	}
	.revision-diff-rendered :global(h3) {
		font-size: 1.2em;
	}
	.revision-diff-rendered :global(h4) {
		font-size: 1.05em;
	}

	.revision-diff-rendered :global(p) {
		margin: 0 0 1em;
		line-height: 1.7;
	}

	.revision-diff-rendered :global(ul),
	.revision-diff-rendered :global(ol) {
		padding-left: 1.5em;
		margin: 0 0 1em;
	}

	.revision-diff-rendered :global(li) {
		margin-bottom: 0.3em;
		line-height: 1.6;
	}

	.revision-diff-rendered :global(blockquote) {
		border-left: 3px solid var(--color-border-strong, #c9d0d9);
		padding: 0.25em 0 0.25em 1em;
		color: var(--color-text-secondary);
		margin: 1em 0;
	}

	.revision-diff-rendered :global(code) {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 0.88em;
		padding: 0.1em 0.35em;
		border-radius: var(--radius-sm, 4px);
		background: var(--color-bg-tertiary, #f0f1f3);
		color: var(--color-text);
	}

	.revision-diff-rendered :global(pre) {
		background: var(--color-bg-tertiary, #f0f1f3);
		border-radius: var(--radius-md, 6px);
		padding: var(--space-4, 16px);
		overflow-x: auto;
		margin: 0 0 1em;
	}

	.revision-diff-rendered :global(pre code) {
		background: none;
		padding: 0;
		font-size: 0.85em;
	}

	.revision-diff-rendered :global(a) {
		color: var(--color-accent);
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	.revision-diff-rendered :global(table) {
		border-collapse: collapse;
		width: 100%;
		margin: 0 0 1em;
		font-size: 0.9em;
	}

	.revision-diff-rendered :global(th),
	.revision-diff-rendered :global(td) {
		border: 1px solid var(--color-border);
		padding: var(--space-2, 8px) var(--space-3, 12px);
		text-align: left;
	}

	.revision-diff-rendered :global(th) {
		background: var(--color-bg-secondary);
		font-weight: var(--font-weight-semibold, 600);
	}

	.revision-diff-rendered :global(hr) {
		border: none;
		border-top: 1px solid var(--color-border);
		margin: 1.5em 0;
	}

	.revision-diff-rendered :global(strong) {
		font-weight: var(--font-weight-semibold, 600);
	}
	.revision-diff-rendered :global(em) {
		font-style: italic;
	}

	.revision-diff-rendered :global(img) {
		max-width: 100%;
		height: auto;
		border-radius: var(--radius-sm, 4px);
	}

	.revision-diff-empty {
		margin: 0;
		color: var(--color-text-secondary, #9aa0ab);
		font-size: var(--text-sm, 14px);
		line-height: 1.5;
	}

	/* ── Dark theme ── */
	:global([data-theme='dark']) .revision-diff-view-toggle__btn--active {
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
	}

	/* ── Mobile ── */
	@media (max-width: 767px) {
		.revision-diff-body {
			padding: var(--space-4, 16px) var(--space-4, 16px) var(--space-8, 32px);
		}

		.revision-diff-banner {
			padding: var(--space-2, 8px) var(--space-3, 12px);
		}

		.revision-diff-banner__row2 {
			gap: var(--space-2, 8px);
		}

		.revision-diff-split__head {
			padding: var(--space-2, 8px) var(--space-3, 12px);
		}

		.revision-diff-split__body {
			padding: var(--space-4, 16px) var(--space-4, 16px) var(--space-6, 24px);
		}

		.revision-diff-rendered {
			font-size: 15px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.revision-diff-view-toggle__btn,
		.revision-diff-close-btn {
			transition: none;
		}
		.revision-diff-spinner {
			animation: none;
		}
	}
</style>
