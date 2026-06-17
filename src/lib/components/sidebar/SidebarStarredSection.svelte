<script lang="ts">
	import * as m from '$lib/paraglide/messages.js';

	type StarItem = {
		id: string;
		documentId: string;
		title: string | null;
		emoji: string | null;
		createdAt: Date | string;
	};

	interface Props {
		stars: StarItem[];
		starsExpanded: boolean;
		currentDocId?: string | null;
		onToggleExpanded: () => void;
		/** Remove a document from the starred list (same handler as the tree star button). */
		onUnstar: (documentId: string, e: MouseEvent) => Promise<void> | void;
	}

	let { stars, starsExpanded, currentDocId, onToggleExpanded, onUnstar }: Props = $props();
</script>

{#snippet iconDoc()}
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
		<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
		<polyline points="14 2 14 8 20 8" />
	</svg>
{/snippet}

{#snippet iconStar()}
	<svg
		width="12"
		height="12"
		viewBox="0 0 24 24"
		fill="currentColor"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<polygon
			points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"
		/>
	</svg>
{/snippet}

<div class="section-accordion">
	<button
		class="section-toggle"
		onclick={onToggleExpanded}
		aria-expanded={starsExpanded}
		aria-controls="starred-list"
	>
		<span class="section-arrow" class:expanded={starsExpanded} aria-hidden="true">
			<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<path d="M8 5l8 7-8 7z" />
			</svg>
		</span>
		<span class="section-label">
			<svg
				width="12"
				height="12"
				viewBox="0 0 24 24"
				fill="currentColor"
				aria-hidden="true"
				style="color: var(--color-warning)"
			>
				<path
					d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"
				/>
			</svg>
			{m.sidebar_starred()}
		</span>
		<span class="section-count">{stars.length}</span>
	</button>
	{#if starsExpanded}
		<ul id="starred-list" class="section-doc-list" role="list">
			{#each stars as star (star.id)}
				<li class="doc-row">
					<a
						href="/doc/{star.documentId}"
						class="doc-link"
						class:active={currentDocId === star.documentId}
						aria-current={currentDocId === star.documentId ? 'page' : undefined}
					>
						<span class="doc-icon" aria-hidden="true">
							{#if star.emoji}
								{star.emoji}
							{:else}
								{@render iconDoc()}
							{/if}
						</span>
						<span class="doc-title">{star.title || m.sidebar_untitled()}</span>
					</a>
					<button
						class="action-btn star-btn"
						onclick={(e) => onUnstar(star.documentId, e)}
						title={m.sidebar_star_remove()}
						aria-label={m.sidebar_unstar_label()}
						aria-pressed="true"
						type="button"
					>
						{@render iconStar()}
					</button>
				</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.section-accordion {
		margin: var(--space-2) 4px 0;
		padding-top: var(--space-1);
		border-top: 1px solid var(--color-border, #e5e7eb);
		padding-bottom: var(--space-1);
		margin-bottom: var(--space-1);
	}

	.section-accordion:first-child {
		margin-top: 0;
		padding-top: 0;
		border-top: none;
	}

	.section-toggle {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		height: 28px;
		padding: 0 6px;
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
	}

	.section-toggle:hover {
		background: var(--color-sidebar-item-hover);
		color: var(--color-text-secondary);
	}

	.section-arrow {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 14px;
		height: 14px;
		color: var(--color-text-tertiary);
		transition: transform 0.15s ease;
	}

	.section-arrow.expanded {
		transform: rotate(90deg);
	}

	.section-label {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 5px;
	}

	.section-count {
		font-size: 11px;
		font-weight: 400;
		text-transform: none;
		letter-spacing: 0;
		background: var(--color-bg-tertiary, #f0f1f3);
		padding: 1px 5px;
		border-radius: 9999px;
		color: var(--color-text-tertiary);
	}

	.section-doc-list {
		list-style: none;
		margin: 2px 0 0;
		padding: 0;
	}

	.section-doc-list .doc-link {
		padding-left: 20px;
	}

	.doc-link {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 32px;
		padding: 0 4px 0 24px;
		text-decoration: none;
		color: var(--color-sidebar-text);
		border-radius: 6px;
		min-width: 0;
		transition: color 0.1s;
	}

	.doc-link:hover {
		color: var(--color-text);
	}

	.doc-link.active {
		background: var(--color-accent-subtle);
		color: var(--color-accent);
	}

	.doc-icon {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 14px;
		height: 14px;
		font-size: 13px;
		line-height: 1;
	}

	.doc-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.doc-row {
		display: flex;
		align-items: center;
		padding-right: 4px;
	}

	.action-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--color-text-tertiary);
		cursor: pointer;
		padding: 0;
		flex-shrink: 0;
		transition:
			background 0.1s,
			color 0.1s;
	}

	.action-btn:hover {
		background: var(--color-sidebar-item-hover);
	}

	/* Every entry in this section is starred, so the star is always the filled
	   amber affordance (mirrors the tree's starred state) — a click removes it. */
	.star-btn {
		color: var(--color-warning, #f59e0b);
	}

	.star-btn:hover {
		color: var(--color-warning, #f59e0b);
	}
</style>
