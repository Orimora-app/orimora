<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { tick } from 'svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { showGamificationToasts } from '$lib/utils/api';
	import * as m from '$lib/paraglide/messages.js';

	interface Collection {
		id: string;
		name: string;
		icon: string | null;
	}

	interface SearchResult {
		id: string;
		title: string | null;
		emoji: string | null;
		collectionId: string | null;
	}

	interface NavItem {
		id: string;
		label: string;
		icon: 'home' | 'search' | 'settings' | 'archive' | 'trash' | 'trophy' | 'sparkles';
		href: string;
		/** When set, choosing this row creates a document instead of navigating. */
		newDocumentCollectionId?: string;
	}

	interface Tag {
		id: string;
		name: string;
		color?: string | null;
	}

	interface DocTemplate {
		id: string;
		name: string;
		title: string;
		emoji: string | null;
	}

	interface Props {
		open: boolean;
		collections?: Collection[];
		tags?: Tag[];
		templates?: DocTemplate[];
		canWrite?: boolean;
		newDocumentCollectionId?: string | null;
		onclose: () => void;
	}

	let {
		open,
		collections = [],
		tags = [],
		templates = [],
		canWrite = false,
		newDocumentCollectionId = null,
		onclose,
	}: Props = $props();

	const NAV_ITEMS: NavItem[] = [
		{ id: 'home', label: m.cmd_nav_home(), icon: 'home', href: '/home' },
		{ id: 'search', label: m.cmd_nav_search(), icon: 'search', href: '/search' },
		{
			id: 'settings',
			label: m.cmd_nav_settings(),
			icon: 'settings',
			href: '/settings/profile',
		},
		{ id: 'archive', label: m.cmd_nav_archive(), icon: 'archive', href: '/archive' },
		{ id: 'trash', label: m.cmd_nav_trash(), icon: 'trash', href: '/trash' },
		{ id: 'leaderboard', label: m.cmd_nav_leaderboard(), icon: 'trophy', href: '/leaderboard' },
	];

	let query = $state('');
	let results = $state<SearchResult[]>([]);
	let loading = $state(false);
	let activeIndex = $state(0);
	let inputEl = $state<HTMLInputElement | null>(null);
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;

	/** True when user is typing a tag query like "#foo" */
	const isTagMode = $derived(query.startsWith('#'));
	const tagQuery = $derived(isTagMode ? query.slice(1).toLowerCase() : '');

	const filteredTags = $derived(
		isTagMode ? tags.filter((t) => t.name.toLowerCase().includes(tagQuery)).slice(0, 8) : []
	);

	const filteredNav = $derived.by(() => {
		if (isTagMode) return [];
		const q = query.trim().toLowerCase();
		const prefix: NavItem[] = [];
		if (canWrite && newDocumentCollectionId) {
			const label = m.cmd_new_document();
			if (!q || label.toLowerCase().includes(q)) {
				prefix.push({
					id: 'new-doc',
					label,
					icon: 'sparkles',
					href: '/home',
					newDocumentCollectionId,
				});
			}
		}
		const rest =
			q.length > 0 ? NAV_ITEMS.filter((n) => n.label.toLowerCase().includes(q)) : NAV_ITEMS;
		return [...prefix, ...rest];
	});

	const filteredCollections = $derived(
		!isTagMode && query.trim()
			? collections.filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
			: !isTagMode
				? collections.slice(0, 5)
				: []
	);

	const filteredTemplates = $derived.by(() => {
		if (isTagMode || !canWrite || templates.length === 0) return [];
		const q = query.trim().toLowerCase();
		const list = q ? templates.filter((t) => t.name.toLowerCase().includes(q)) : templates;
		return list.slice(0, 12);
	});

	// Flat list of all visible items for keyboard navigation
	const allItems = $derived([
		...filteredTags.map((t) => ({ type: 'tag' as const, item: t })),
		...filteredNav.map((n) => ({ type: 'nav' as const, item: n })),
		...filteredTemplates.map((t) => ({ type: 'template' as const, item: t })),
		...filteredCollections.map((c) => ({ type: 'collection' as const, item: c })),
		...results.map((r) => ({ type: 'doc' as const, item: r })),
	]);

	// Focus input when palette opens
	$effect(() => {
		if (open) {
			tick().then(() => inputEl?.focus());
			query = '';
			results = [];
			activeIndex = 0;
		}
	});

	// Reset activeIndex when items change
	$effect(() => {
		const _ = allItems.length;
		activeIndex = 0;
	});

	async function search(q: string) {
		// Tag mode: no API call needed, filtering is local
		if (q.startsWith('#') || !q.trim()) {
			results = [];
			loading = false;
			return;
		}
		loading = true;
		try {
			const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
			if (res.ok) {
				const data = await res.json();
				results = Array.isArray(data.data) ? data.data : [];
			}
		} catch {
			results = [];
		} finally {
			loading = false;
		}
	}

	function handleInput() {
		if (debounceTimer) clearTimeout(debounceTimer);
		// In tag mode we filter locally – no debounce needed
		if (query.startsWith('#')) {
			results = [];
			return;
		}
		debounceTimer = setTimeout(() => search(query), 200);
	}

	async function createNewDocument(collectionId: string) {
		try {
			const res = await fetch('/api/documents.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ collectionId }),
			});
			if (!res.ok) {
				const err = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(err.error ?? `HTTP ${res.status}`);
			}
			const json = (await res.json()) as { data: { id: string }; meta?: unknown };
			showGamificationToasts(json as Parameters<typeof showGamificationToasts>[0]);
			await invalidate('app:collections');
			toast.success(m.cmd_toast_doc_created());
			await goto(`/doc/${json.data.id}`);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.cmd_toast_doc_create_failed());
		}
	}

	async function createFromTemplate(templateId: string) {
		try {
			const res = await fetch('/api/documents.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ templateId }),
			});
			if (!res.ok) {
				const err = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(err.error ?? `HTTP ${res.status}`);
			}
			const json = (await res.json()) as { data: { id: string }; meta?: unknown };
			showGamificationToasts(json as Parameters<typeof showGamificationToasts>[0]);
			await invalidate('app:collections');
			toast.success(m.cmd_toast_template_created());
			await goto(`/doc/${json.data.id}`);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.cmd_toast_doc_create_failed());
		}
	}

	function activate(index: number) {
		const entry = allItems[index];
		if (!entry) return;
		onclose();
		if (entry.type === 'tag') {
			goto(`/search?tag=${encodeURIComponent(entry.item.name)}`);
		} else if (entry.type === 'nav') {
			if (entry.item.newDocumentCollectionId) {
				void createNewDocument(entry.item.newDocumentCollectionId);
			} else {
				goto(entry.item.href);
			}
		} else if (entry.type === 'template') {
			void createFromTemplate(entry.item.id);
		} else if (entry.type === 'collection') {
			goto(`/search?collectionId=${encodeURIComponent(entry.item.id)}`);
		} else {
			goto(`/doc/${entry.item.id}`);
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			onclose();
			return;
		}
		if (e.key === 'Tab') {
			e.preventDefault();
			return;
		}
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			activeIndex = (activeIndex + 1) % Math.max(allItems.length, 1);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			activeIndex =
				(activeIndex - 1 + Math.max(allItems.length, 1)) % Math.max(allItems.length, 1);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			activate(activeIndex);
		}
	}
</script>

{#if open}
	<!-- Backdrop -->
	<div class="palette-backdrop" onclick={onclose} role="presentation" aria-hidden="true"></div>

	<!-- Palette dialog -->
	<!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
	<div
		class="palette"
		role="dialog"
		aria-modal="true"
		aria-label={m.cmd_aria_label()}
		tabindex="-1"
		onkeydown={handleKeydown}
	>
		<!-- Search input -->
		<div class="palette-input-wrap">
			<svg
				class="palette-search-icon"
				width="16"
				height="16"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"
			>
				<circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
			</svg>
			<input
				bind:this={inputEl}
				bind:value={query}
				oninput={handleInput}
				type="text"
				class="palette-input"
				placeholder={m.cmd_placeholder()}
				autocomplete="off"
				spellcheck="false"
				role="combobox"
				aria-expanded="true"
				aria-controls="palette-listbox"
				aria-haspopup="listbox"
				aria-autocomplete="list"
			/>
			{#if loading}
				<span class="palette-spinner" aria-hidden="true"></span>
			{/if}
		</div>

		<!-- Tag mode hint -->
		{#if isTagMode}
			<div class="palette-tag-hint" aria-live="polite">
				<span class="palette-tag-hint__icon" aria-hidden="true">#</span>
				<span>{m.cmd_tag_search_hint()}<strong>{tagQuery || '…'}</strong></span>
			</div>
		{/if}

		<!-- Results list -->
		<div
			id="palette-listbox"
			class="palette-results"
			role="listbox"
			aria-label={m.cmd_results_aria()}
		>
			{#if filteredTags.length > 0}
				<div class="palette-group">
					<span class="palette-group-label">{m.cmd_group_tags()}</span>
					{#each filteredTags as tag, i (tag.id)}
						{@const idx = i}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<button
							class="palette-item"
							class:active={activeIndex === idx}
							role="option"
							aria-selected={activeIndex === idx}
							onclick={() => activate(idx)}
							onmouseenter={() => (activeIndex = idx)}
						>
							<span
								class="palette-item-icon palette-item-icon--tag"
								aria-hidden="true"
							>
								{#if tag.color}
									<span class="palette-tag-swatch" style:background={tag.color}
									></span>
								{:else}
									#
								{/if}
							</span>
							<span class="palette-item-label">{tag.name}</span>
							<span class="palette-item-hint">{m.cmd_search_by_tag()}</span>
						</button>
					{/each}
				</div>
			{:else if isTagMode && tagQuery}
				<div class="palette-empty">{m.cmd_no_tag_found({ query: tagQuery })}</div>
			{/if}

			{#if filteredNav.length > 0}
				<div class="palette-group">
					<span class="palette-group-label">{m.cmd_group_navigation()}</span>
					{#each filteredNav as nav, i (nav.id)}
						{@const idx = filteredTags.length + i}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<button
							class="palette-item"
							class:active={activeIndex === idx}
							role="option"
							aria-selected={activeIndex === idx}
							onclick={() => activate(idx)}
							onmouseenter={() => (activeIndex = idx)}
						>
							<span class="palette-item-icon" aria-hidden="true">
								{#if nav.icon === 'home'}🏠
								{:else if nav.icon === 'search'}🔍
								{:else if nav.icon === 'settings'}⚙️
								{:else if nav.icon === 'archive'}🗃️
								{:else if nav.icon === 'trash'}🗑️
								{:else if nav.icon === 'trophy'}🏆
								{:else if nav.icon === 'sparkles'}✨
								{/if}
							</span>
							<span class="palette-item-label">{nav.label}</span>
						</button>
					{/each}
				</div>
			{/if}

			{#if filteredTemplates.length > 0}
				{@const offset = filteredTags.length + filteredNav.length}
				<div class="palette-group">
					<span class="palette-group-label">{m.cmd_group_templates()}</span>
					{#each filteredTemplates as tmpl, i (tmpl.id)}
						{@const idx = offset + i}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<button
							class="palette-item"
							class:active={activeIndex === idx}
							role="option"
							aria-selected={activeIndex === idx}
							onclick={() => activate(idx)}
							onmouseenter={() => (activeIndex = idx)}
						>
							<span class="palette-item-icon" aria-hidden="true"
								>{tmpl.emoji ?? '📋'}</span
							>
							<span class="palette-item-label">{tmpl.name}</span>
							<span class="palette-item-hint">{tmpl.title}</span>
						</button>
					{/each}
				</div>
			{/if}

			{#if filteredCollections.length > 0}
				{@const offset =
					filteredTags.length + filteredNav.length + filteredTemplates.length}
				<div class="palette-group">
					<span class="palette-group-label">{m.cmd_group_collections()}</span>
					{#each filteredCollections as col, i (col.id)}
						{@const idx = offset + i}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<button
							class="palette-item"
							class:active={activeIndex === idx}
							role="option"
							aria-selected={activeIndex === idx}
							onclick={() => activate(idx)}
							onmouseenter={() => (activeIndex = idx)}
						>
							<span class="palette-item-icon" aria-hidden="true"
								>{col.icon ?? '📁'}</span
							>
							<span class="palette-item-label">{col.name}</span>
						</button>
					{/each}
				</div>
			{/if}

			{#if results.length > 0}
				{@const offset =
					filteredTags.length +
					filteredNav.length +
					filteredTemplates.length +
					filteredCollections.length}
				<div class="palette-group">
					<span class="palette-group-label">{m.cmd_group_documents()}</span>
					{#each results as doc, i (doc.id)}
						{@const idx = offset + i}
						<!-- svelte-ignore a11y_click_events_have_key_events -->
						<button
							class="palette-item"
							class:active={activeIndex === idx}
							role="option"
							aria-selected={activeIndex === idx}
							onclick={() => activate(idx)}
							onmouseenter={() => (activeIndex = idx)}
						>
							<span class="palette-item-icon" aria-hidden="true"
								>{doc.emoji ?? '📄'}</span
							>
							<span class="palette-item-label">{doc.title ?? m.cmd_untitled()}</span>
						</button>
					{/each}
				</div>
			{/if}

			{#if allItems.length === 0 && query.trim()}
				<div class="palette-empty">{m.cmd_no_results({ query })}</div>
			{/if}
		</div>

		<div class="palette-footer">
			<span><kbd>↑↓</kbd> {m.cmd_hint_navigate()}</span>
			<span><kbd>↵</kbd> {m.cmd_hint_open()}</span>
			<span><kbd>Esc</kbd> {m.cmd_hint_close()}</span>
		</div>
	</div>
{/if}

<style>
	.palette-backdrop {
		position: fixed;
		inset: 0;
		background: rgba(0, 0, 0, 0.4);
		backdrop-filter: blur(2px);
		-webkit-backdrop-filter: blur(2px);
		z-index: calc(var(--z-modal) - 1);
	}

	.palette {
		position: fixed;
		top: clamp(48px, 10vh, 120px);
		left: 50%;
		transform: translateX(-50%);
		width: min(640px, calc(100vw - 32px));
		max-height: min(520px, calc(100dvh - 80px));
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-xl);
		box-shadow: var(--shadow-lg);
		z-index: var(--z-modal);
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	/* ── Input ── */
	.palette-input-wrap {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border-bottom: 1px solid var(--color-border);
		flex-shrink: 0;
	}

	.palette-search-icon {
		color: var(--color-text-tertiary);
		flex-shrink: 0;
	}

	.palette-input {
		flex: 1;
		border: none;
		background: transparent;
		font-size: var(--text-base);
		color: var(--color-text);
		outline: none;
		font-family: inherit;
		min-height: 40px;

		&::placeholder {
			color: var(--color-text-tertiary);
		}
	}

	/* ── Spinner ── */
	.palette-spinner {
		width: 14px;
		height: 14px;
		border: 2px solid var(--color-border);
		border-top-color: var(--color-accent);
		border-radius: 50%;
		animation: spin 0.6s linear infinite;
		flex-shrink: 0;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	/* ── Results ── */
	.palette-results {
		flex: 1;
		overflow-y: auto;
		padding: var(--space-2) 0;
		min-height: 0;
	}

	.palette-group {
		padding: 0 var(--space-2);
	}

	.palette-group + .palette-group {
		margin-top: var(--space-2);
		padding-top: var(--space-2);
		border-top: 1px solid var(--color-border);
	}

	.palette-group-label {
		display: block;
		font-size: var(--text-xs);
		font-weight: var(--font-weight-semibold);
		color: var(--color-text-tertiary);
		text-transform: uppercase;
		letter-spacing: 0.06em;
		padding: var(--space-1) var(--space-2) var(--space-1);
	}

	.palette-item {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		width: 100%;
		padding: var(--space-2) var(--space-2);
		min-height: 44px;
		border: none;
		background: transparent;
		border-radius: var(--radius-md);
		cursor: pointer;
		text-align: left;
		font-family: inherit;
		font-size: var(--text-sm);
		color: var(--color-text);
		transition: background var(--transition-fast);

		&.active,
		&:hover {
			background: var(--color-bg-secondary);
		}
	}

	.palette-item-icon {
		font-size: 1rem;
		line-height: 1;
		flex-shrink: 0;
		width: 20px;
		text-align: center;
	}

	.palette-item-label {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.palette-item-icon--tag {
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		color: var(--color-accent);
		background: var(--color-accent-subtle);
		border-radius: var(--radius-sm);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 20px;
		min-height: 20px;
	}

	.palette-tag-swatch {
		width: 12px;
		height: 12px;
		border-radius: var(--radius-full);
		border: 1px solid color-mix(in srgb, var(--color-border) 50%, transparent);
		box-sizing: border-box;
	}

	.palette-item-hint {
		font-size: var(--text-xs);
		color: var(--color-text-tertiary);
		flex-shrink: 0;
	}

	/* ── Tag mode hint bar ── */
	.palette-tag-hint {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		background: var(--color-accent-subtle);
		border-bottom: 1px solid var(--color-border);
		font-size: var(--text-sm);
		color: var(--color-text-secondary);
		flex-shrink: 0;
	}

	.palette-tag-hint__icon {
		font-weight: var(--font-weight-bold);
		color: var(--color-accent);
	}

	.palette-tag-hint strong {
		color: var(--color-accent);
	}

	/* ── Empty state ── */
	.palette-empty {
		padding: var(--space-8) var(--space-4);
		text-align: center;
		color: var(--color-text-tertiary);
		font-size: var(--text-sm);
	}

	/* ── Footer ── */
	.palette-footer {
		display: flex;
		gap: var(--space-4);
		padding: var(--space-2) var(--space-4);
		border-top: 1px solid var(--color-border);
		flex-shrink: 0;

		span {
			display: flex;
			align-items: center;
			gap: var(--space-1);
			font-size: var(--text-xs);
			color: var(--color-text-tertiary);
		}
	}

	kbd {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		padding: 1px 5px;
		border: 1px solid var(--color-border-strong);
		border-radius: 4px;
		font-family: inherit;
		font-size: 10px;
		color: var(--color-text-secondary);
		background: var(--color-bg-secondary);
	}
</style>
