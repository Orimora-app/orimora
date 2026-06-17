<script lang="ts">
	import { onMount } from 'svelte';
	import * as m from '$lib/paraglide/messages.js';

	type TagItem = {
		id: string;
		name: string;
		documentCount: number;
		color?: string | null;
		favorite: boolean;
	};

	type SortMode = 'name' | 'docs';

	interface Props {
		tags: TagItem[];
		tagsExpanded: boolean;
		activeTagFilter: string | null;
		onToggleExpanded: () => void;
		onTagClick: (tagId: string, tagName: string) => void;
		onToggleFavorite: (tagId: string) => void;
	}

	let {
		tags,
		tagsExpanded,
		activeTagFilter,
		onToggleExpanded,
		onTagClick,
		onToggleFavorite,
	}: Props = $props();

	let sortMode = $state<SortMode>('name');
	let dropdownOpen = $state(false);
	let headerRef = $state<HTMLElement | null>(null);

	const pinnedTags = $derived(
		tags.filter((t) => t.favorite).sort((a, b) => a.name.localeCompare(b.name))
	);

	const unpinnedTags = $derived(
		tags
			.filter((t) => !t.favorite)
			.sort((a, b) => {
				if (sortMode === 'docs') {
					const diff = b.documentCount - a.documentCount;
					return diff !== 0 ? diff : a.name.localeCompare(b.name);
				}
				return a.name.localeCompare(b.name);
			})
	);

	function handleClickOutside(e: MouseEvent) {
		if (dropdownOpen && headerRef && !headerRef.contains(e.target as Node)) {
			dropdownOpen = false;
		}
	}

	onMount(() => {
		document.addEventListener('mousedown', handleClickOutside);
		return () => document.removeEventListener('mousedown', handleClickOutside);
	});
</script>

<div class="tags-accordion">
	<div class="tags-accordion-header" bind:this={headerRef}>
		<button
			class="tags-accordion-toggle"
			onclick={onToggleExpanded}
			aria-expanded={tagsExpanded}
			aria-controls="tags-list"
		>
			<span class="tags-accordion-arrow" class:expanded={tagsExpanded} aria-hidden="true">
				<svg
					width="10"
					height="10"
					viewBox="0 0 24 24"
					fill="currentColor"
					aria-hidden="true"
				>
					<path d="M8 5l8 7-8 7z" />
				</svg>
			</span>
			<span class="tags-accordion-label">{m.sidebar_tags()}</span>
			<span class="tags-accordion-count">{tags.length}</span>
		</button>
		<button
			class="options-btn"
			class:open={dropdownOpen}
			aria-label={m.sidebar_tags_options_aria()}
			aria-expanded={dropdownOpen}
			aria-haspopup="menu"
			onclick={() => (dropdownOpen = !dropdownOpen)}
		>
			<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<circle cx="5" cy="12" r="2" />
				<circle cx="12" cy="12" r="2" />
				<circle cx="19" cy="12" r="2" />
			</svg>
		</button>
		{#if dropdownOpen}
			<div class="dropdown" role="menu">
				<button
					class="dropdown-item"
					class:active={sortMode === 'name'}
					role="menuitem"
					onclick={() => {
						sortMode = 'name';
						dropdownOpen = false;
					}}
				>
					<span class="dropdown-check" aria-hidden="true"
						>{sortMode === 'name' ? '✓' : ''}</span
					>
					{m.sidebar_tags_sort_name_asc()}
				</button>
				<button
					class="dropdown-item"
					class:active={sortMode === 'docs'}
					role="menuitem"
					onclick={() => {
						sortMode = 'docs';
						dropdownOpen = false;
					}}
				>
					<span class="dropdown-check" aria-hidden="true"
						>{sortMode === 'docs' ? '✓' : ''}</span
					>
					{m.sidebar_tags_sort_docs_desc()}
				</button>
				<div class="dropdown-divider" role="separator"></div>
				<a
					href="/settings/tags"
					class="dropdown-item"
					role="menuitem"
					onclick={() => (dropdownOpen = false)}
				>
					<svg
						width="13"
						height="13"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path
							d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z"
						/>
						<line x1="7" y1="7" x2="7.01" y2="7" />
					</svg>
					{m.sidebar_tags_manage()}
				</a>
			</div>
		{/if}
	</div>

	{#if tagsExpanded}
		<ul id="tags-list" class="tags-list" role="list">
			{#each pinnedTags as tag (tag.id)}
				<li class="tag-row">
					<button
						class="tag-filter-btn"
						class:active={activeTagFilter === tag.id}
						onclick={() => onTagClick(tag.id, tag.name)}
					>
						<span
							class="tag-dot"
							class:tag-dot--custom={!!tag.color}
							style:background={tag.color ?? undefined}
							aria-hidden="true"
						></span>
						#{tag.name}
						<span class="tag-count">{tag.documentCount}</span>
					</button>
					<button
						class="star-btn is-favorite"
						aria-label={m.sidebar_tags_unfavorite_aria({ name: tag.name })}
						onclick={(e) => {
							e.stopPropagation();
							onToggleFavorite(tag.id);
						}}
					>
						<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
							<path
								fill="#f59e0b"
								d="M11.48 3.499a.562.562 0 0 1 1.04 0l2.125 5.111a.563.563 0 0 0 .475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 0 0-.182.557l1.285 5.385a.562.562 0 0 1-.84.61l-4.725-2.885a.563.563 0 0 0-.586 0L6.982 20.54a.562.562 0 0 1-.84-.61l1.285-5.386a.562.562 0 0 0-.182-.557l-4.204-3.602a.562.562 0 0 1 .321-.988l5.518-.442a.563.563 0 0 0 .475-.345L11.48 3.5z"
							/>
						</svg>
					</button>
				</li>
			{/each}

			{#if pinnedTags.length > 0 && unpinnedTags.length > 0}
				<li role="separator" aria-hidden="true">
					<hr class="pinned-divider" />
				</li>
			{/if}

			{#each unpinnedTags as tag (tag.id)}
				<li class="tag-row">
					<button
						class="tag-filter-btn"
						class:active={activeTagFilter === tag.id}
						onclick={() => onTagClick(tag.id, tag.name)}
					>
						<span
							class="tag-dot"
							class:tag-dot--custom={!!tag.color}
							style:background={tag.color ?? undefined}
							aria-hidden="true"
						></span>
						#{tag.name}
						<span class="tag-count">{tag.documentCount}</span>
					</button>
					<button
						class="star-btn"
						aria-label={m.sidebar_tags_favorite_aria({ name: tag.name })}
						onclick={(e) => {
							e.stopPropagation();
							onToggleFavorite(tag.id);
						}}
					>
						<svg
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.75"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
						>
							<path
								d="M11.48 3.499a.562.562 0 0 1 1.04 0l2.125 5.111a.563.563 0 0 0 .475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 0 0-.182.557l1.285 5.385a.562.562 0 0 1-.84.61l-4.725-2.885a.563.563 0 0 0-.586 0L6.982 20.54a.562.562 0 0 1-.84-.61l1.285-5.386a.562.562 0 0 0-.182-.557l-4.204-3.602a.562.562 0 0 1 .321-.988l5.518-.442a.563.563 0 0 0 .475-.345L11.48 3.5z"
							/>
						</svg>
					</button>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.tags-accordion {
		margin: var(--space-2) 4px 0;
		border-top: 1px solid var(--color-border, #e5e7eb);
		padding-top: var(--space-1);
	}

	.tags-accordion-header {
		position: relative;
		display: flex;
		align-items: center;
		gap: 2px;

		&:hover .options-btn,
		& .options-btn.open {
			opacity: 1;
			pointer-events: auto;
		}
	}

	.tags-accordion-toggle {
		display: flex;
		align-items: center;
		gap: 6px;
		flex: 1;
		min-width: 0;
		height: 28px;
		padding: 0 4px 0 6px;
		border: none;
		background: transparent;
		font-size: 12px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary, #718096);
		border-radius: 6px;
		cursor: pointer;
		text-align: left;
		transition:
			background var(--transition-fast, 100ms ease),
			color var(--transition-fast);

		&:hover {
			background: var(--color-sidebar-item-hover);
			color: var(--color-text-secondary);
		}
	}

	.tags-accordion-arrow {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 14px;
		height: 14px;
		color: var(--color-text-tertiary);
		transition: transform 0.15s ease;
	}

	.tags-accordion-arrow.expanded {
		transform: rotate(90deg);
	}

	.tags-accordion-label {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.tags-accordion-count {
		font-size: 11px;
		font-weight: 400;
		text-transform: none;
		letter-spacing: 0;
		background: var(--color-bg-tertiary, #f0f1f3);
		padding: 1px 5px;
		border-radius: 9999px;
		color: var(--color-text-tertiary);
		flex-shrink: 0;
	}

	.options-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 24px;
		height: 24px;
		padding: 0;
		border: none;
		background: transparent;
		color: var(--color-text-tertiary);
		border-radius: 4px;
		cursor: pointer;
		opacity: 0;
		pointer-events: none;
		transition:
			opacity var(--transition-fast, 100ms ease),
			background var(--transition-fast, 100ms ease),
			color var(--transition-fast, 100ms ease);

		&:hover {
			background: var(--color-sidebar-item-hover);
			color: var(--color-text-secondary);
		}
	}

	.dropdown {
		position: absolute;
		right: 4px;
		top: calc(100% + 2px);
		z-index: 50;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md, 6px);
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
		min-width: 160px;
		padding: 4px;
	}

	.dropdown-item {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 6px 8px;
		border: none;
		background: transparent;
		font-size: var(--text-sm, 12px);
		color: var(--color-text-secondary);
		border-radius: var(--radius-sm, 4px);
		cursor: pointer;
		text-align: left;
		text-decoration: none;
		transition: background var(--transition-fast, 100ms ease);

		&:hover {
			background: var(--color-sidebar-item-hover);
		}

		&.active {
			font-weight: 600;
			color: var(--color-text-primary);
		}
	}

	.dropdown-check {
		width: 14px;
		flex-shrink: 0;
		font-size: 11px;
		color: var(--color-accent);
	}

	.dropdown-divider {
		height: 1px;
		background: var(--color-border);
		margin: 4px 0;
	}

	.tags-list {
		list-style: none;
		margin: 2px 0 0;
		padding: 0;
	}

	.tag-row {
		display: flex;
		align-items: center;
		gap: 0;
	}

	.tag-filter-btn {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex: 1;
		min-width: 0;
		padding: 4px 4px 4px 20px;
		border: none;
		background: transparent;
		font-size: 12px;
		color: var(--color-sidebar-text, #374151);
		border-radius: 6px;
		cursor: pointer;
		text-align: left;
		transition: background var(--transition-fast, 100ms ease);

		&:hover {
			background: var(--color-sidebar-item-hover);
		}

		&.active {
			background: var(--color-accent-subtle);
			color: var(--color-accent);
		}
	}

	.tag-dot {
		width: 8px;
		height: 8px;
		border-radius: var(--radius-full);
		background: currentColor;
		opacity: 0.5;
		flex-shrink: 0;
	}

	.tag-dot--custom {
		opacity: 1;
		border: 1px solid color-mix(in srgb, var(--color-border) 55%, transparent);
		box-sizing: border-box;
	}

	.tag-count {
		margin-left: auto;
		font-size: 11px;
		color: var(--color-text-tertiary);
		flex-shrink: 0;
	}

	.star-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 32px;
		height: 32px;
		padding: 0;
		border: none;
		background: transparent;
		color: var(--color-text-tertiary);
		cursor: pointer;
		border-radius: 4px;
		transition:
			color var(--transition-fast, 100ms ease),
			background var(--transition-fast, 100ms ease);

		&:hover {
			color: #f59e0b;
			background: var(--color-sidebar-item-hover);
		}

		&.is-favorite {
			color: #f59e0b;
		}
	}

	.pinned-divider {
		height: 1px;
		background: var(--color-border);
		margin: 4px 0;
		border: none;
	}
</style>
