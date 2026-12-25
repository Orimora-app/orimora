<script lang="ts">
	/**
	 * Nested-Documents block — shows direct child documents of the current document.
	 *
	 * Two modes:
	 * - 'grid'  : Overview-doc mode (empty body + children). Card grid, rendered above the editor.
	 * - 'list'  : Normal mode. Compact list, rendered below the editor.
	 *
	 * The "New subdocument" button creates a child and navigates to it immediately.
	 */
	import { goto, invalidate } from '$app/navigation';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import { formatRelativeTime } from '#lib/utils/date.ts';
	import * as m from '#lib/paraglide/messages.js';

	type ChildDocument = {
		id: string;
		title: string;
		emoji: string | null;
		text: string | null;
		updatedAt: Date | string;
		publishedAt: Date | string | null;
	};

	interface Props {
		documents: ChildDocument[];
		/** ID of the parent document — used when creating a new child. */
		parentId: string;
		/** Collection of the parent — required for the create API. */
		collectionId: string | null;
		canWrite: boolean;
		/** Rendering mode: 'grid' for overview-doc, 'list' for normal bottom placement. */
		mode: 'grid' | 'list';
	}

	let { documents, parentId, collectionId, canWrite, mode }: Props = $props();

	let creating = $state(false);

	/** Returns the first ~120 chars of plain text as a preview. */
	function textPreview(text: string | null): string {
		if (!text?.trim()) return '';
		return text.trim().slice(0, 120) + (text.trim().length > 120 ? '…' : '');
	}

	async function createChild(): Promise<void> {
		if (creating) return;
		creating = true;
		try {
			const res = await fetch('/api/documents.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ collectionId, parentDocumentId: parentId }),
			});
			if (!res.ok) {
				toast.error('Unterdokument konnte nicht erstellt werden.');
				return;
			}
			// API envelope is `{ ok, data, meta? }` (api-helpers `ok()`),
			// not the raw record — read `data.id`, not `id`.
			const json = (await res.json()) as { ok?: boolean; data?: { id?: string } };
			if (json.data?.id) {
				await invalidate('app:collections');
				await goto(`/doc/${json.data.id}`);
			}
		} catch {
			toast.error('Unterdokument konnte nicht erstellt werden.');
		} finally {
			creating = false;
		}
	}
</script>

<section
	class="nested-docs"
	class:nested-docs--grid={mode === 'grid'}
	class:nested-docs--list={mode === 'list'}
	aria-label={m.nested_docs_title()}
>
	<div class="nested-docs__frame">
		<header class="nested-docs__header">
			<h2 class="nested-docs__heading caps">
				{#snippet iconNested()}
					<svg
						width="14"
						height="14"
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
						<line x1="8" y1="13" x2="16" y2="13" />
						<line x1="8" y1="17" x2="11" y2="17" />
					</svg>
				{/snippet}
				{@render iconNested()}
				{m.nested_docs_title()}
				{#if documents.length > 0}
					<span class="nested-docs__count" aria-label="({documents.length})">
						{documents.length}
					</span>
				{/if}
			</h2>

			{#if canWrite}
				<button
					class="nested-docs__add-btn"
					onclick={createChild}
					disabled={creating}
					type="button"
					title={m.nested_docs_new()}
					aria-label={m.nested_docs_new()}
				>
					<svg
						width="13"
						height="13"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.5"
						stroke-linecap="round"
						aria-hidden="true"
					>
						<line x1="12" y1="5" x2="12" y2="19" />
						<line x1="5" y1="12" x2="19" y2="12" />
					</svg>
					{m.nested_docs_new()}
				</button>
			{/if}
		</header>

		{#if documents.length === 0}
			<p class="nested-docs__empty">{m.nested_docs_empty()}</p>
		{:else if mode === 'grid'}
			<ul class="nested-docs__grid" role="list">
				{#each documents as doc (doc.id)}
					<li>
						<a href="/doc/{doc.id}" class="nested-docs__card">
							<div class="nested-docs__card-header">
								<span class="nested-docs__card-icon" aria-hidden="true">
									{#if doc.emoji}
										{doc.emoji}
									{:else}
										<svg
											width="15"
											height="15"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="1.75"
											stroke-linecap="round"
											stroke-linejoin="round"
											aria-hidden="true"
										>
											<path
												d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
											/>
											<polyline points="14 2 14 8 20 8" />
										</svg>
									{/if}
								</span>
								<span class="nested-docs__card-title">
									{doc.title || m.sidebar_untitled()}
								</span>
							</div>
							{#if textPreview(doc.text)}
								<span class="nested-docs__card-preview">
									{textPreview(doc.text)}
								</span>
							{/if}
							<span class="nested-docs__card-meta">
								{m.nested_docs_updated({ time: formatRelativeTime(doc.updatedAt) })}
							</span>
						</a>
					</li>
				{/each}
			</ul>
		{:else}
			<ul class="nested-docs__list" role="list">
				{#each documents as doc (doc.id)}
					<li>
						<a href="/doc/{doc.id}" class="nested-docs__row">
							<span class="nested-docs__row-icon" aria-hidden="true">
								{#if doc.emoji}
									{doc.emoji}
								{:else}
									<svg
										width="14"
										height="14"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										stroke-linejoin="round"
										aria-hidden="true"
									>
										<path
											d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
										/>
										<polyline points="14 2 14 8 20 8" />
									</svg>
								{/if}
							</span>
							<span class="nested-docs__row-title">
								{doc.title || m.sidebar_untitled()}
							</span>
							<span class="nested-docs__row-meta">
								{formatRelativeTime(doc.updatedAt)}
							</span>
						</a>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</section>

<style>
	/* ── Shell ── */

	.nested-docs {
		font-size: 14px;
		color: var(--color-text);
	}

	/*
	 * Grid uses the FULL doc container width (no --content-max-width clamp)
	 * so cards can flow into all available horizontal space and fill the
	 * area beside/under the title — Notion-style overview. The list mode
	 * still respects the editor reading width to stay aligned with body
	 * text below.
	 */
	.nested-docs--grid {
		padding: 0 48px var(--space-lg, 24px);
		box-sizing: border-box;
		width: 100%;
		/* Cap the block at four columns and centre it on wide / full-bleed layouts
		   (e.g. 21:9) instead of letting cards sprawl across the whole width. ~1200px
		   fits four ~270px cards (incl. the 48px side padding); a fifth column would
		   need ~1230px, so it stays at four. Narrower layouts are unaffected. */
		max-width: 1200px;
		margin-inline: auto;
	}

	/* Overview (grid) mode: wrap header + cards in a bordered container so the
	   section reads as one grouped block on the paper background. The outer
	   --grid padding keeps this frame aligned with the body-text gutter. */
	.nested-docs--grid .nested-docs__frame {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg, 10px);
		padding: var(--space-4);
		background: color-mix(in srgb, var(--color-text, #1a1a1a) 2%, transparent);
	}

	.nested-docs--list {
		padding: var(--space-lg, 24px) 48px var(--space-xl, 32px);
		max-width: var(--content-max-width, 616px);
		margin-inline: auto;
		box-sizing: border-box;
		width: 100%;
		border-top: 1px solid var(--color-border);
	}

	/* ── Header ── */

	.nested-docs__header {
		display: flex;
		align-items: center;
		gap: var(--space-sm, 8px);
		margin-bottom: var(--space-md, 16px);
	}

	.nested-docs__heading {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 0;
		font-size: 13px;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--color-text-secondary);
	}

	.nested-docs--grid .nested-docs__heading {
		font-size: 15px;
		letter-spacing: 0;
		text-transform: none;
		color: var(--color-text);
		font-weight: 600;
	}

	.nested-docs__count {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 18px;
		height: 18px;
		padding: 0 5px;
		border-radius: 9px;
		background: var(--color-border);
		color: var(--color-text-secondary);
		font-size: 11px;
		font-weight: 500;
		line-height: 1;
	}

	.nested-docs__add-btn {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 5px 10px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md, 6px);
		background: transparent;
		color: var(--color-text-secondary);
		font-size: 12px;
		font-family: inherit;
		cursor: pointer;
		transition:
			background 0.1s,
			color 0.1s,
			border-color 0.1s;
		white-space: nowrap;
		min-height: 30px;
	}

	.nested-docs__add-btn:hover {
		background: var(--color-sidebar-item-hover);
		color: var(--color-text);
		border-color: var(--color-text-tertiary);
	}

	.nested-docs__add-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	/* ── Empty state ── */

	.nested-docs__empty {
		margin: 0;
		padding: var(--space-sm, 8px) 0;
		color: var(--color-text-tertiary);
		font-size: 13px;
		font-style: italic;
	}

	/* ── Grid layout ── */

	.nested-docs__grid {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		/*
		 * Auto-fill grid: as many columns as fit, each at least 220px wide,
		 * sharing remaining space equally. Adapts automatically to the doc
		 * container width — no media-query break-points needed.
		 */
		grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
		gap: var(--space-sm, 8px);
		/*
		 * grid-auto-rows: 1fr forces every row to have the same height as the
		 * tallest row, so cards in row 2 match cards in row 1 even when their
		 * preview-text length differs.
		 */
		grid-auto-rows: 1fr;
	}

	.nested-docs__grid > li {
		display: flex;
	}

	.nested-docs__card {
		display: flex;
		flex-direction: column;
		gap: 5px;
		padding: 10px 12px;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-md, 8px);
		background: var(--color-surface, var(--color-bg));
		text-decoration: none;
		color: var(--color-text);
		/* Fill the grid cell — combined with grid-auto-rows: 1fr this gives
		   uniform card heights across rows. */
		flex: 1;
		width: 100%;
		min-height: 92px;
		transition:
			border-color 0.15s,
			box-shadow 0.15s,
			background 0.15s;
	}

	.nested-docs__card:hover {
		border-color: var(--color-accent, #3b82f6);
		box-shadow: 0 2px 8px color-mix(in srgb, var(--color-accent, #3b82f6) 12%, transparent);
		background: color-mix(
			in srgb,
			var(--color-accent, #3b82f6) 3%,
			var(--color-surface, var(--color-bg))
		);
	}

	.nested-docs__card-header {
		display: flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
	}

	.nested-docs__card-icon {
		display: flex;
		align-items: center;
		flex-shrink: 0;
		font-size: 15px;
		line-height: 1;
		color: var(--color-text-secondary);
		width: 18px;
	}

	.nested-docs__card-title {
		flex: 1;
		min-width: 0;
		font-size: 13px;
		font-weight: 600;
		color: var(--color-text);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.nested-docs__card-preview {
		font-size: 12px;
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
		line-height: 1.5;
	}

	.nested-docs__card-meta {
		font-size: 11px;
		color: var(--color-text-tertiary);
		margin-top: auto;
	}

	/* ── List layout ── */

	.nested-docs__list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.nested-docs__row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 7px 8px;
		border-radius: var(--radius-md, 6px);
		text-decoration: none;
		color: var(--color-text);
		transition: background 0.1s;
		min-height: 36px;
	}

	.nested-docs__row:hover {
		background: var(--color-sidebar-item-hover);
	}

	.nested-docs__row-icon {
		display: flex;
		align-items: center;
		flex-shrink: 0;
		width: 20px;
		font-size: 16px;
		line-height: 1;
		color: var(--color-text-secondary);
	}

	.nested-docs__row-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 14px;
	}

	.nested-docs__row-meta {
		flex-shrink: 0;
		font-size: 12px;
		color: var(--color-text-tertiary);
	}

	/* ── Mobile ── */

	@media (max-width: 767px) {
		/* Match .doc-header mobile padding so the heading stays under the title */
		.nested-docs--grid {
			padding: 0 16px var(--space-md, 16px);
		}
		.nested-docs--list {
			padding: var(--space-md, 16px) 16px var(--space-lg, 24px);
		}
	}
</style>
