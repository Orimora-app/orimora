<script lang="ts">
	import * as m from '$lib/paraglide/messages.js';
	import { zen } from '$lib/stores/zen.svelte';
	import { classifyRelativeUpdate } from '$lib/utils/date';
	import EmojiPicker from '$lib/components/ui/EmojiPicker.svelte';
	import type { PanelView } from '$lib/stores/docPanel.svelte';

	interface Props {
		documentId: string;
		isPublished: boolean;
		viewMode: boolean;
		emoji: string;
		canWrite: boolean;
		isAdmin: boolean;
		isFullWidth: boolean;
		starred: boolean;
		starLoading: boolean;
		panelView: PanelView | null;
		updatedAt: string | Date;
		lastModifiedByName?: string | null;
		backlinksCount: number;
		// Callbacks — business logic stays in the page.
		requestPublishChange: (target: boolean) => void;
		setViewMode: (next: boolean) => void;
		saveEmoji: (next: string) => void;
		togglePanel: () => void;
		toggleStar: () => void;
		toggleFullWidth: () => void;
		handleDuplicate: () => void;
		handleArchive: () => void;
		onMove: () => void;
		onRequiredReadingOpen: () => void;
		onDelete: () => void;
	}

	let {
		documentId,
		isPublished,
		viewMode,
		emoji,
		canWrite,
		isAdmin,
		isFullWidth,
		starred,
		starLoading,
		panelView,
		updatedAt,
		lastModifiedByName = null,
		backlinksCount,
		requestPublishChange,
		setViewMode,
		saveEmoji,
		togglePanel,
		toggleStar,
		toggleFullWidth,
		handleDuplicate,
		handleArchive,
		onMove,
		onRequiredReadingOpen,
		onDelete,
	}: Props = $props();

	// Actions dropdown state is local to the meta bar.
	let actionsOpen = $state(false);

	function closeAllMenus() {
		actionsOpen = false;
	}

	function formatUpdatedAt(date: Date | string): string {
		const d = typeof date === 'string' ? new Date(date) : date;
		const rel = classifyRelativeUpdate(Date.now(), d.getTime());
		switch (rel.kind) {
			case 'just_now':
				return m.doc_updated_just_now();
			case 'minutes':
				return m.doc_updated_min_ago({ count: String(rel.count) });
			case 'hours':
				return m.doc_updated_hours_ago({ count: String(rel.count) });
			case 'date':
				return m.doc_updated_date({ date: d.toLocaleDateString() });
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && actionsOpen) closeAllMenus();
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- Close dropdown on outside click -->
{#if actionsOpen}
	<div
		class="overlay-dismiss"
		role="presentation"
		aria-hidden="true"
		onclick={closeAllMenus}
	></div>
{/if}

<div class="doc-meta" class:zen-hidden={zen.active}>
	<div
		class="segmented-toggle segmented-toggle--status"
		role="group"
		aria-label={m.doc_status_label()}
	>
		<button
			type="button"
			class="segmented-option"
			class:active={!isPublished}
			aria-pressed={!isPublished}
			title={m.doc_status_set_draft_title()}
			onclick={() => requestPublishChange(false)}
		>
			<span class="segmented-dot segmented-dot--draft" aria-hidden="true"></span>
			{m.doc_draft_badge()}
		</button>
		<button
			type="button"
			class="segmented-option"
			class:active={isPublished}
			aria-pressed={isPublished}
			title={m.doc_status_set_published_title()}
			onclick={() => requestPublishChange(true)}
		>
			<span class="segmented-dot segmented-dot--published" aria-hidden="true"></span>
			{m.doc_published_badge()}
		</button>
	</div>

	<span class="updated-at">
		{formatUpdatedAt(updatedAt)}
		{#if lastModifiedByName}
			<span class="updated-by">{m.doc_updated_by({ name: lastModifiedByName })}</span>
		{/if}
	</span>

	<div
		class="segmented-toggle segmented-toggle--view"
		role="group"
		aria-label={m.doc_view_toggle_label()}
	>
		<button
			type="button"
			class="segmented-option"
			class:active={viewMode}
			aria-pressed={viewMode}
			title={m.doc_reading_hint()}
			onclick={() => setViewMode(true)}
		>
			<svg
				width="13"
				height="13"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				aria-hidden="true"
			>
				<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
				<circle cx="12" cy="12" r="3" />
			</svg>
			<span class="segmented-option__label">{m.doc_reading_label()}</span>
		</button>
		<button
			type="button"
			class="segmented-option"
			class:active={!viewMode}
			aria-pressed={!viewMode}
			title={m.doc_edit_hint()}
			onclick={() => setViewMode(false)}
		>
			<svg
				width="13"
				height="13"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				aria-hidden="true"
			>
				<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
				<path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
			</svg>
			<span class="segmented-option__label">{m.doc_edit_label()}</span>
		</button>
	</div>

	{#if canWrite && !viewMode}
		<EmojiPicker value={emoji} align="end" onValueChange={saveEmoji}>
			{#snippet trigger({ props })}
				<button
					{...props}
					type="button"
					class="meta-btn meta-btn--icon"
					aria-label={m.doc_icon_set()}
					title={m.doc_icon_set()}
				>
					{#if emoji}
						<span class="meta-btn__emoji" aria-hidden="true">{emoji}</span>
					{:else}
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
							<circle cx="12" cy="12" r="10" />
							<path d="M8 14s1.5 2 4 2 4-2 4-2" />
							<line x1="9" y1="9" x2="9.01" y2="9" />
							<line x1="15" y1="9" x2="15.01" y2="9" />
						</svg>
					{/if}
					<span class="meta-btn__label">{m.doc_icon()}</span>
				</button>
			{/snippet}
		</EmojiPicker>
	{/if}

	<!-- Fokus-Modus: direkter Meta-Button. Bringt auf Mobile wie Desktop
		signifikant mehr Lesefläche (kein Header, keine Sidebar, keine
		Meta-Zeile). -->
	<button
		class="meta-btn"
		onclick={() => zen.enter()}
		aria-label={m.editor_zen_enter_title()}
		title={m.editor_zen_enter_title()}
	>
		<svg
			width="13"
			height="13"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			aria-hidden="true"
		>
			<path d="M8 3H5a2 2 0 0 0-2 2v3" />
			<path d="M21 8V5a2 2 0 0 0-2-2h-3" />
			<path d="M3 16v3a2 2 0 0 0 2 2h3" />
			<path d="M16 21h3a2 2 0 0 0 2-2v-3" />
		</svg>
		<span class="meta-btn__label">{m.editor_zen_enter()}</span>
	</button>

	<!-- Panel-Toggle: öffnet/schließt die rechte Doc-Leiste; die Tab-Wahl passiert
		im Panel selbst. Ersetzt das frühere Panels-Dropdown + den KI-Button. -->
	<button
		class="meta-btn meta-btn--panels"
		class:active={panelView !== null}
		onclick={togglePanel}
		aria-pressed={panelView !== null}
		aria-label={m.doc_panels_label()}
		title={m.doc_panels_title()}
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
			<rect x="3" y="3" width="18" height="18" rx="2" />
			<line x1="15" y1="3" x2="15" y2="21" />
		</svg>
		<span class="meta-btn__label">{m.doc_panels()}</span>
		{#if backlinksCount > 0}
			<span class="backlink-count">{backlinksCount}</span>
		{/if}
	</button>

	<!-- Actions dropdown -->
	<div class="actions-wrapper">
		<button
			class="meta-btn"
			onclick={() => {
				actionsOpen = !actionsOpen;
			}}
			aria-haspopup="menu"
			aria-expanded={actionsOpen}
			aria-label={m.doc_actions_label()}
		>
			<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
				<circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle
					cx="19"
					cy="12"
					r="1.5"
				/>
			</svg>
			<span class="meta-btn__label">{m.doc_actions()}</span>
		</button>

		{#if actionsOpen}
			<div class="actions-menu" role="menu">
				<button
					class="menu-item"
					role="menuitem"
					disabled={starLoading}
					onclick={() => {
						actionsOpen = false;
						void toggleStar();
					}}
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill={starred ? 'currentColor' : 'none'}
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
						style={starred ? 'color: #f59e0b;' : ''}
					>
						<polygon
							points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"
						/>
					</svg>
					{starred ? m.doc_star_remove() : m.doc_star_add()}
				</button>
				<button
					class="menu-item"
					role="menuitem"
					onclick={() => {
						actionsOpen = false;
						void toggleFullWidth();
					}}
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
						><path
							d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 0-2 2h-3"
						/></svg
					>
					{isFullWidth ? m.doc_width_normal_title() : m.doc_width_full_title()}
				</button>
				<div class="menu-divider" role="separator"></div>
				<button
					class="menu-item"
					role="menuitem"
					onclick={() => {
						actionsOpen = false;
						handleDuplicate();
					}}
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"
						><rect x="9" y="9" width="13" height="13" rx="2" /><path
							d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"
						/></svg
					>
					{m.doc_duplicate()}
				</button>
				<button
					class="menu-item"
					role="menuitem"
					onclick={() => {
						actionsOpen = false;
						onMove();
					}}
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"><path d="M5 12h14M12 5l7 7-7 7" /></svg
					>
					{m.doc_move_to()}
				</button>
				{#if isAdmin}
					<button
						class="menu-item"
						role="menuitem"
						onclick={() => {
							actionsOpen = false;
							onRequiredReadingOpen();
						}}
					>
						<svg
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"
							><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" /><path
								d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"
							/></svg
						>
						{m.req_read_assign_title()}
					</button>
				{/if}
				<div class="menu-divider" role="separator"></div>
				<a
					class="menu-item"
					role="menuitem"
					href="/api/documents.export?id={documentId}&format=markdown"
					download
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"
						><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline
							points="7 10 12 15 17 10"
						/><line x1="12" y1="15" x2="12" y2="3" /></svg
					>
					{m.doc_export_markdown()}
				</a>
				<a
					class="menu-item"
					role="menuitem"
					href="/api/documents.export?id={documentId}&format=zip"
					download
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"
						><path
							d="M21 8v13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h9z"
						/><polyline points="13 2 13 9 20 9" /><path
							d="M10 12h2v2h-2v2h2v2h-2v-2"
						/></svg
					>
					{m.doc_export_zip()}
				</a>
				<a
					class="menu-item"
					role="menuitem"
					href="/api/documents.export?id={documentId}&format=json"
					download
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h7" /></svg
					>
					{m.doc_export_json()}
				</a>
				<button
					class="menu-item"
					role="menuitem"
					type="button"
					onclick={() => {
						actionsOpen = false;
						setTimeout(() => window.print(), 0);
					}}
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"
						><polyline points="6 9 6 2 18 2 18 9" /><path
							d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"
						/><rect x="6" y="14" width="12" height="8" /></svg
					>
					{m.doc_print()}
				</button>
				<div class="menu-divider" role="separator"></div>
				<button
					class="menu-item"
					role="menuitem"
					onclick={() => {
						actionsOpen = false;
						handleArchive();
					}}
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"
						><polyline points="21 8 21 21 3 21 3 8" /><rect
							x="1"
							y="3"
							width="22"
							height="5"
						/><line x1="10" y1="12" x2="14" y2="12" /></svg
					>
					{m.doc_archive()}
				</button>
				<button
					class="menu-item danger"
					role="menuitem"
					onclick={() => {
						actionsOpen = false;
						onDelete();
					}}
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						aria-hidden="true"
						><polyline points="3 6 5 6 21 6" /><path
							d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"
						/></svg
					>
					{m.doc_delete()}
				</button>
			</div>
		{/if}
	</div>
</div>

<style>
	.doc-meta {
		display: flex;
		align-items: center;
		flex-direction: row;
		gap: 12px;
		padding: 8px 48px;
		font-size: 12px;
		color: var(--text-secondary, #6b7280);
		flex-shrink: 0;
		justify-content: flex-end;
		position: sticky;
		top: 36px; /* park directly below .doc-sticky-bar */
		/* Keep --z-dropdown so the actions dropdown (.actions-menu) remains
		   accessible above the side panel. */
		z-index: var(--z-dropdown, 100);
		background: var(--color-bg, #fff);
	}

	.zen-hidden {
		display: none !important;
	}

	/* ── Segmented toggle (status + view mode) ── */
	.segmented-toggle {
		display: inline-flex;
		align-items: stretch;
		padding: 2px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-sm, 5px);
		background: var(--color-bg-secondary, #f3f4f6);
		gap: 2px;
		font-size: 12px;
		min-height: 28px;
	}

	.segmented-option {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 9px;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--color-text-tertiary, #9ca3af);
		font-size: inherit;
		font-weight: 500;
		font-family: inherit;
		cursor: pointer;
		transition:
			background var(--transition-fast),
			color var(--transition-fast),
			box-shadow var(--transition-fast),
			opacity var(--transition-fast);
		line-height: 1.2;
		opacity: 0.75;
	}

	.segmented-option:hover:not(.active):not(:disabled) {
		color: var(--color-text-secondary, #6b7280);
		opacity: 1;
		background: color-mix(in srgb, var(--color-text, #1a1a1a) 5%, transparent);
	}

	.segmented-option:focus-visible {
		outline: 2px solid var(--color-accent, #3b82f6);
		outline-offset: 1px;
	}

	.segmented-option.active {
		background: var(--color-surface, #fff);
		color: var(--color-text, #1a1a1a);
		opacity: 1;
		box-shadow:
			0 1px 2px rgba(0, 0, 0, 0.06),
			0 0 0 1px rgba(0, 0, 0, 0.04);
		cursor: default;
	}

	.segmented-toggle--view .segmented-option.active {
		color: var(--color-accent, #3b82f6);
	}

	.segmented-dot {
		width: 7px;
		height: 7px;
		border-radius: 999px;
		flex-shrink: 0;
		display: inline-block;
		filter: saturate(0.4);
		transition:
			filter var(--transition-fast),
			box-shadow var(--transition-fast);
	}

	.segmented-option.active .segmented-dot {
		filter: saturate(1);
	}

	.segmented-dot--draft {
		background: var(--color-warning);
	}

	.segmented-option.active .segmented-dot--draft {
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-warning) 18%, transparent);
	}

	.segmented-dot--published {
		background: var(--color-success);
	}

	.segmented-option.active .segmented-dot--published {
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-success) 18%, transparent);
	}

	.updated-at {
		margin-right: auto;
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.updated-by {
		color: var(--text-secondary, #6b7280);
		font-size: 12px;

		&::before {
			content: '·';
			margin-right: 5px;
		}
	}

	/* ── Generic meta bar button ── */
	.meta-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 4px 10px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-sm, 5px);
		background: transparent;
		color: var(--color-text-secondary, #6b7280);
		font-size: 12px;
		cursor: pointer;
		font-family: inherit;
		transition:
			background var(--transition-base),
			color var(--transition-base),
			border-color var(--transition-base);

		&:hover:not(:disabled) {
			background: var(--color-bg-secondary);
			color: var(--color-text);
		}

		&:disabled {
			opacity: 0.6;
			cursor: not-allowed;
		}

		&.active {
			background: var(--color-accent-subtle);
			color: var(--color-accent);
			border-color: color-mix(in srgb, var(--color-accent) 40%, transparent);
		}
	}

	.meta-btn__emoji {
		font-size: 15px;
		line-height: 1;
	}

	/* ── Actions dropdown ── */
	.actions-wrapper {
		position: relative;
	}

	.overlay-dismiss {
		position: fixed;
		inset: 0;
		z-index: calc(var(--z-dropdown, 100) - 1);
	}

	.actions-menu {
		position: absolute;
		top: calc(100% + 4px);
		right: 0;
		z-index: var(--z-dropdown, 100);
		background: var(--color-surface, #fff);
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-lg, 10px);
		box-shadow:
			0 8px 24px rgba(0, 0, 0, 0.12),
			0 2px 8px rgba(0, 0, 0, 0.06);
		padding: 4px;
		min-width: 180px;
		animation: menu-in 0.1s ease;
	}

	@keyframes menu-in {
		from {
			opacity: 0;
			transform: translateY(-4px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.menu-item {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 7px 10px;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--color-text, #1a1a1a);
		font-size: 13px;
		font-family: inherit;
		cursor: pointer;
		text-align: left;
		text-decoration: none;
		transition: background var(--transition-fast);
		white-space: nowrap;

		&:hover {
			background: var(--color-bg-secondary, #f3f4f6);
		}

		&.danger {
			color: var(--color-danger, #ef4444);
			&:hover {
				background: rgba(239, 68, 68, 0.08);
			}
		}
	}

	.menu-item--active {
		background: var(--color-accent-tint, rgba(59, 130, 246, 0.1));
		color: var(--color-accent, #3b82f6);
	}

	.menu-item--active:hover {
		background: var(--color-accent-tint-hover, rgba(59, 130, 246, 0.16));
	}

	.menu-divider {
		height: 1px;
		background: var(--color-border, #e5e7eb);
		margin: 4px 0;
	}

	/* ── Backlinks count badge ── */
	.backlink-count {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 15px;
		height: 15px;
		padding: 0 3px;
		border-radius: 8px;
		background: var(--color-accent, var(--accent, #3b82f6));
		color: #fff;
		font-size: 10px;
		font-weight: 600;
		line-height: 1;
	}

	/* Mobile: labels hidden, icon-only meta buttons. */
	@media (max-width: 639px) {
		.meta-btn__label {
			display: none;
		}

		.meta-btn {
			padding: 6px 8px;
			min-width: 36px;
			justify-content: center;
		}
	}

	@media (max-width: 767px) {
		.doc-meta {
			flex-wrap: wrap;
			gap: var(--space-1, 4px);
			padding: var(--space-2, 8px) var(--space-3, 12px);
			top: 32px; /* smaller breadcrumb on mobile */
			/* No overflow clip — the absolute dropdown menus must escape the bar. */
			overflow: visible;
		}

		.updated-at,
		.updated-by {
			display: none;
		}

		.meta-btn {
			padding: 6px;
			min-width: 32px;
			min-height: 32px;
			justify-content: center;
			font-size: 0;
			gap: 0;
		}

		.meta-btn > :global(svg) {
			font-size: 13px;
		}

		.meta-btn :global(.backlink-count) {
			font-size: 10px;
			margin-left: 2px;
		}

		.segmented-toggle {
			min-height: 36px;
		}

		.segmented-toggle--status .segmented-option {
			padding: 6px 8px;
			font-size: 0;
			gap: 0;
			min-width: 36px;
			justify-content: center;
		}

		.segmented-toggle--view .segmented-option__label {
			display: none;
		}

		.segmented-toggle--view .segmented-option {
			padding: 6px 10px;
			min-width: 36px;
			justify-content: center;
			gap: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.actions-menu {
			animation: none;
		}
	}
</style>
