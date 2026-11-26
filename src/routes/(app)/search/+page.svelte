<script lang="ts">
	import { goto } from '$app/navigation';
	import * as m from '#lib/paraglide/messages.js';
	import EmptyState from '#lib/components/ui/EmptyState.svelte';
	import VirtualList from '#lib/components/ui/VirtualList.svelte';
	import type { PageData } from './$types';

	/** Threshold above which virtual scrolling is activated */
	const VIRTUAL_THRESHOLD = 30;

	interface Props {
		data: PageData;
	}

	let { data }: Props = $props();

	let inputValue = $state('');
	let showFilterPanel = $state(false);

	$effect(() => {
		inputValue = data.query;
	});

	const hasResults = $derived(data.results.length > 0);
	const hasActiveFilters = $derived(
		data.tagNames.length > 0 || !!data.collectionId || !!data.status
	);

	const activeCollectionName = $derived(
		data.collections.find((c) => c.id === data.collectionId)?.name ?? null
	);

	/** Tags not yet in the active set — the "add tag" dropdown only offers these. */
	const availableTags = $derived(data.tags.filter((t) => !data.tagNames.includes(t.name)));

	function tagColor(name: string): string | null {
		return data.tags.find((t) => t.name === name)?.color ?? null;
	}

	function buildSearchUrl(overrides: {
		q?: string;
		tags?: string[];
		collectionId?: string | null;
		status?: string | null;
	}): string {
		const params = new URLSearchParams();
		const q = overrides.q ?? data.query;
		const tags = 'tags' in overrides ? (overrides.tags ?? []) : data.tagNames;
		const col = 'collectionId' in overrides ? overrides.collectionId : data.collectionId;
		const st = 'status' in overrides ? overrides.status : data.status;

		if (q?.trim()) params.set('q', q.trim());
		// Repeated `tag` params express the multi-tag AND filter in the URL.
		for (const t of tags) params.append('tag', t);
		if (col) params.set('collectionId', col);
		if (st) params.set('status', st);

		const qs = params.toString();
		return qs ? `/search?${qs}` : '/search';
	}

	/** Add a tag to the active AND-filter set (deduped). */
	function addTagUrl(name: string): string {
		return buildSearchUrl({ tags: [...new Set([...data.tagNames, name])] });
	}

	/** Remove a single tag from the active AND-filter set. */
	function removeTagUrl(name: string): string {
		return buildSearchUrl({ tags: data.tagNames.filter((t) => t !== name) });
	}

	function onSearchSubmit(event: SubmitEvent): void {
		event.preventDefault();
		void goto(buildSearchUrl({ q: inputValue }));
	}

	function formatRelativeTime(dateInput: Date | string): string {
		const date = new Date(dateInput);
		const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
		const seconds = Math.round((date.getTime() - Date.now()) / 1000);
		const divisions: Array<{
			limit: number;
			unit: Intl.RelativeTimeFormatUnit;
			divisor: number;
		}> = [
			{ limit: 60, unit: 'second', divisor: 1 },
			{ limit: 3600, unit: 'minute', divisor: 60 },
			{ limit: 86400, unit: 'hour', divisor: 3600 },
			{ limit: 604800, unit: 'day', divisor: 86400 },
			{ limit: 2629800, unit: 'week', divisor: 604800 },
			{ limit: 31557600, unit: 'month', divisor: 2629800 },
			{ limit: Number.POSITIVE_INFINITY, unit: 'year', divisor: 31557600 },
		];
		for (const { limit, unit, divisor } of divisions) {
			if (Math.abs(seconds) < limit) {
				return rtf.format(Math.round(seconds / divisor), unit);
			}
		}
		return rtf.format(0, 'year');
	}
</script>

<svelte:head>
	<title>{data.query ? m.search_title_query({ query: data.query }) : m.search_title()}</title>
</svelte:head>

<div class="search-page">
	<header class="search-header">
		<h1 class="title">{m.search_heading()}</h1>

		<form
			class="search-form"
			onsubmit={onSearchSubmit}
			role="search"
			aria-label={m.nav_search_label()}
		>
			<label class="visually-hidden" for="search-input">{m.search_query_label()}</label>
			<input
				id="search-input"
				class="search-input"
				type="search"
				name="q"
				autocomplete="off"
				placeholder={m.search_placeholder()}
				bind:value={inputValue}
			/>
			<button
				type="button"
				class="filter-toggle"
				class:filter-toggle--active={hasActiveFilters}
				aria-label={m.search_toggle_filters()}
				aria-expanded={showFilterPanel}
				onclick={() => (showFilterPanel = !showFilterPanel)}
			>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
				</svg>
				{#if hasActiveFilters}
					<span class="filter-badge" aria-hidden="true"></span>
				{/if}
			</button>
			<button type="submit" class="search-submit">{m.search_submit()}</button>
		</form>

		{#if showFilterPanel}
			<div class="filter-panel" role="group" aria-label={m.search_filters_aria()}>
				<div class="filter-row">
					<label class="filter-label" for="filter-collection">
						{m.search_filter_collection()}
					</label>
					<select
						id="filter-collection"
						class="filter-select"
						value={data.collectionId ?? ''}
						onchange={(e) => {
							const val = (e.currentTarget as HTMLSelectElement).value;
							void goto(buildSearchUrl({ collectionId: val || null }));
						}}
					>
						<option value="">{m.search_all_collections()}</option>
						{#each data.collections as col (col.id)}
							<option value={col.id}>{col.name}</option>
						{/each}
					</select>
				</div>

				<div class="filter-row">
					<label class="filter-label" for="filter-tag">{m.search_filter_tags()}</label>
					<select
						id="filter-tag"
						class="filter-select"
						value=""
						disabled={availableTags.length === 0}
						onchange={(e) => {
							const sel = e.currentTarget as HTMLSelectElement;
							const val = sel.value;
							sel.value = ''; // reset to the placeholder so it stays an "add" control
							if (val) void goto(addTagUrl(val));
						}}
					>
						<option value="" disabled selected>{m.search_add_tag()}</option>
						{#each availableTags as tag (tag.id)}
							<option value={tag.name}>#{tag.name}</option>
						{/each}
					</select>
				</div>

				<div class="filter-row">
					<span class="filter-label" id="filter-status-label">
						{m.search_filter_status()}
					</span>
					<div class="status-chips" role="group" aria-labelledby="filter-status-label">
						{#each [['', m.search_status_all()], ['published', m.search_status_published()], ['draft', m.search_status_draft()]] as [val, label] (val)}
							<button
								type="button"
								class="status-chip"
								class:status-chip--active={(data.status ?? '') === val}
								onclick={() => void goto(buildSearchUrl({ status: val || null }))}
							>
								{label}
							</button>
						{/each}
					</div>
				</div>

				{#if hasActiveFilters}
					<button
						type="button"
						class="clear-all"
						onclick={() =>
							void goto(
								buildSearchUrl({ tags: [], collectionId: null, status: null })
							)}
					>
						{m.search_clear_filters()}
					</button>
				{/if}
			</div>
		{/if}

		{#if hasActiveFilters}
			<div class="active-filters" role="status" aria-label={m.search_active_filters_aria()}>
				{#each data.tagNames as tagName (tagName)}
					{@const c = tagColor(tagName)}
					<span
						class="filter-chip"
						class:filter-chip--colored={!!c}
						style={c ? `--tag-c: ${c}` : undefined}
					>
						{#if c}
							<span
								class="filter-chip__swatch"
								aria-hidden="true"
								style:background={c}
							></span>
						{/if}
						<span class="filter-chip__label">
							{m.search_chip_tag()} <strong>#{tagName}</strong>
						</span>
						<button
							type="button"
							class="filter-chip__remove"
							aria-label={m.search_remove_tag_filter()}
							onclick={() => void goto(removeTagUrl(tagName))}
						>
							×
						</button>
					</span>
				{/each}
				{#if activeCollectionName}
					<span class="filter-chip">
						<span class="filter-chip__label">
							{m.search_chip_collection()}
							<strong>{activeCollectionName}</strong>
						</span>
						<button
							type="button"
							class="filter-chip__remove"
							aria-label={m.search_remove_collection_filter()}
							onclick={() => void goto(buildSearchUrl({ collectionId: null }))}
						>
							×
						</button>
					</span>
				{/if}
				{#if data.status}
					<span class="filter-chip">
						<span class="filter-chip__label">
							{m.search_chip_status()}
							<strong>
								{data.status === 'published'
									? m.search_status_published()
									: m.search_status_draft()}
							</strong>
						</span>
						<button
							type="button"
							class="filter-chip__remove"
							aria-label={m.search_remove_status_filter()}
							onclick={() => void goto(buildSearchUrl({ status: null }))}
						>
							×
						</button>
					</span>
				{/if}
			</div>
		{/if}
	</header>

	{#if hasResults}
		{#if data.results.length >= VIRTUAL_THRESHOLD}
			<VirtualList
				items={data.results}
				itemHeight={88}
				height="calc(100vh - 220px)"
				overscan={4}
			>
				{#snippet renderItem(item)}
					<div class="result-item">
						<a class="result-card" href="/doc/{item.id}">
							<div class="result-main">
								<span class="result-title-row">
									{#if item.emoji}
										<span class="result-emoji" aria-hidden="true">
											{item.emoji}
										</span>
									{/if}
									<span class="result-title">{item.title}</span>
								</span>
								{#if item.collectionName}
									<span class="result-meta">
										<span class="result-collection">{item.collectionName}</span>
										{#if item.publishedAt}
											<span class="result-status result-status--published">
												{m.search_status_published()}
											</span>
										{:else}
											<span class="result-status result-status--draft">
												{m.search_status_draft()}
											</span>
										{/if}
									</span>
								{/if}
								{#if item.snippet}
									<p class="result-snippet">{@html item.snippet}</p>
								{/if}
							</div>
							<time
								class="result-time"
								datetime={new Date(item.updatedAt).toISOString()}
							>
								{formatRelativeTime(item.updatedAt)}
							</time>
						</a>
					</div>
				{/snippet}
			</VirtualList>
		{:else}
			<ol class="results" aria-label={m.search_results_aria()}>
				{#each data.results as item (item.id)}
					<li class="result-item">
						<a class="result-card" href="/doc/{item.id}">
							<div class="result-main">
								<span class="result-title-row">
									{#if item.emoji}
										<span class="result-emoji" aria-hidden="true">
											{item.emoji}
										</span>
									{/if}
									<span class="result-title">{item.title}</span>
								</span>
								{#if item.collectionName}
									<span class="result-meta">
										<span class="result-collection">{item.collectionName}</span>
										{#if item.publishedAt}
											<span class="result-status result-status--published">
												{m.search_status_published()}
											</span>
										{:else}
											<span class="result-status result-status--draft">
												{m.search_status_draft()}
											</span>
										{/if}
									</span>
								{/if}
								{#if item.snippet}
									<p class="result-snippet">{@html item.snippet}</p>
								{/if}
							</div>
							<time
								class="result-time"
								datetime={new Date(item.updatedAt).toISOString()}
							>
								{formatRelativeTime(item.updatedAt)}
							</time>
						</a>
					</li>
				{/each}
			</ol>
		{/if}
	{:else}
		<EmptyState
			title={data.query || hasActiveFilters
				? data.query
					? m.search_no_results_query({ query: data.query })
					: m.search_no_results()
				: m.search_start()}
			description={data.query || hasActiveFilters
				? m.search_no_results_hint()
				: m.search_start_hint()}
		>
			{#snippet icon()}
				<svg
					width="22"
					height="22"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.75"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<circle cx="11" cy="11" r="8" />
					<line x1="21" y1="21" x2="16.65" y2="16.65" />
				</svg>
			{/snippet}
		</EmptyState>
	{/if}
</div>

<style>
	.search-page {
		margin: 0 auto;
		max-width: 760px;
		padding: var(--space-8) var(--space-6);
	}

	.search-header {
		margin-bottom: var(--space-8);
	}

	.title {
		font-size: var(--text-2xl);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		margin: 0 0 var(--space-4);
		line-height: var(--line-height-tight);
	}

	/* ── Search form ──────────────────────────────────────── */
	.search-form {
		display: flex;
		gap: var(--space-2);
		align-items: stretch;
	}

	.search-input {
		flex: 1;
		min-width: 0;
		padding: var(--space-2) var(--space-3);
		font-size: var(--text-base);
		font-family: var(--font-sans);
		color: var(--color-text);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		box-shadow: var(--shadow-sm);
		line-height: var(--line-height-normal);
	}

	.search-input:focus {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
		border-color: var(--color-accent);
	}

	.filter-toggle {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2.5rem;
		height: 2.5rem;
		padding: 0;
		color: var(--color-text-secondary);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		cursor: pointer;
		flex-shrink: 0;
		transition:
			background 0.15s,
			color 0.15s,
			border-color 0.15s;
	}

	.filter-toggle:hover,
	.filter-toggle--active {
		color: var(--color-accent);
		border-color: var(--color-accent);
		background: var(--color-accent-subtle);
	}

	.filter-toggle:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.filter-badge {
		position: absolute;
		top: 4px;
		right: 4px;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--color-accent);
	}

	.search-submit {
		padding: var(--space-2) var(--space-4);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		font-family: var(--font-sans);
		color: var(--color-text-inverse);
		background: var(--color-accent);
		border: none;
		border-radius: var(--radius-md);
		cursor: pointer;
		box-shadow: var(--shadow-sm);
		white-space: nowrap;
	}

	.search-submit:hover {
		background: var(--color-accent-hover);
	}

	.search-submit:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	/* ── Filter panel ──────────────────────────────────────── */
	.filter-panel {
		margin-top: var(--space-3);
		padding: var(--space-4);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.filter-row {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}

	.filter-label {
		flex-shrink: 0;
		width: 80px;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		color: var(--color-text-secondary);
	}

	.filter-select {
		flex: 1;
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-sm);
		font-family: var(--font-sans);
		color: var(--color-text);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md);
		min-width: 0;
	}

	.filter-select:focus {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.status-chips {
		display: flex;
		gap: var(--space-1);
	}

	.status-chip {
		padding: var(--space-1) var(--space-3);
		font-size: var(--text-sm);
		font-family: var(--font-sans);
		color: var(--color-text-secondary);
		background: var(--color-surface);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-full);
		cursor: pointer;
		transition:
			background 0.12s,
			color 0.12s,
			border-color 0.12s;
	}

	.status-chip:hover {
		border-color: var(--color-accent);
		color: var(--color-accent);
	}

	.status-chip--active {
		background: var(--color-accent);
		border-color: var(--color-accent);
		color: var(--color-text-inverse);
		font-weight: var(--font-weight-medium);
	}

	.status-chip:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.clear-all {
		align-self: flex-start;
		padding: var(--space-1) var(--space-2);
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		background: transparent;
		border: none;
		cursor: pointer;
		text-decoration: underline;
	}

	.clear-all:hover {
		color: var(--color-text);
	}

	/* ── Active filter chips ───────────────────────────────── */
	.active-filters {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
		margin-top: var(--space-3);
	}

	.filter-chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2) var(--space-1) var(--space-3);
		background: var(--color-accent-subtle);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-full);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
	}

	.filter-chip__label strong {
		color: var(--color-accent);
		font-weight: var(--font-weight-medium);
	}

	.filter-chip--colored {
		background: color-mix(in srgb, var(--tag-c) 22%, var(--color-surface));
		border-color: color-mix(in srgb, var(--tag-c) 40%, transparent);
	}

	.filter-chip--colored .filter-chip__label strong {
		color: var(--color-text);
	}

	.filter-chip__swatch {
		width: 10px;
		height: 10px;
		border-radius: var(--radius-full);
		flex-shrink: 0;
		border: 1px solid color-mix(in srgb, var(--color-border) 55%, transparent);
		box-sizing: border-box;
	}

	.filter-chip__remove {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.25rem;
		height: 1.25rem;
		font-size: var(--text-base);
		line-height: 1;
		color: var(--color-text-tertiary);
		background: transparent;
		border: none;
		border-radius: 50%;
		cursor: pointer;
		padding: 0;
	}

	.filter-chip__remove:hover {
		color: var(--color-text);
		background: var(--color-bg-overlay);
	}

	/* ── Results ────────────────────────────────────────────── */
	.results {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.result-card {
		display: flex;
		gap: var(--space-4);
		align-items: flex-start;
		justify-content: space-between;
		text-decoration: none;
		color: inherit;
		padding: var(--space-3) var(--space-4);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
		box-shadow: var(--shadow-sm);
		transition:
			border-color 0.15s ease,
			box-shadow 0.15s ease,
			background-color 0.15s ease;
	}

	.result-card:hover {
		border-color: var(--color-accent);
		box-shadow: var(--shadow-md);
		background: var(--color-surface);
	}

	.result-card:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.result-main {
		min-width: 0;
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
	}

	.result-title-row {
		display: flex;
		align-items: baseline;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.result-emoji {
		font-size: var(--text-lg);
		line-height: 1;
	}

	.result-title {
		font-size: var(--text-lg);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text);
		line-height: var(--line-height-tight);
	}

	.result-meta {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.result-collection {
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
	}

	.result-status {
		font-size: var(--text-xs);
		font-weight: var(--font-weight-medium);
		padding: 1px 6px;
		border-radius: var(--radius-full);
	}

	.result-status--published {
		background: color-mix(in srgb, var(--color-success, #22c55e) 15%, transparent);
		color: var(--color-success, #16a34a);
	}

	.result-status--draft {
		background: var(--color-bg-overlay);
		color: var(--color-text-tertiary);
	}

	.result-snippet {
		margin: var(--space-1) 0 0;
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		line-height: var(--line-height-relaxed);
	}

	.result-snippet :global(mark) {
		/* Brand-tinted highlight, stronger than the text selection so matches
		   stand out; text stays in the normal colour for readable contrast.
		   rgba fallback for engines where color-mix on a custom prop fails. */
		background: rgba(0, 105, 219, 0.28);
		background: color-mix(in srgb, var(--color-accent) 28%, transparent);
		color: var(--color-text);
		font-weight: var(--font-weight-semibold);
		border-radius: 2px;
		padding: 0 2px;
	}

	.result-time {
		flex-shrink: 0;
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		white-space: nowrap;
		margin-top: 2px;
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	@media (prefers-reduced-motion: reduce) {
		.result-card {
			transition: none;
		}
	}

	@media (max-width: 600px) {
		.search-page {
			padding: var(--space-4);
		}

		.filter-row {
			flex-direction: column;
			align-items: flex-start;
		}

		.filter-label {
			width: auto;
		}

		.filter-select {
			width: 100%;
		}
	}
</style>
