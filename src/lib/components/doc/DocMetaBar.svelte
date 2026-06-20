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
		toggleAiPanel: () => void;
		openPanel: (view: PanelView) => void;
		closePanel: () => void;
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
		toggleAiPanel,
		openPanel,
		closePanel,
		toggleStar,
		toggleFullWidth,
		handleDuplicate,
		handleArchive,
		onMove,
		onRequiredReadingOpen,
		onDelete,
	}: Props = $props();

	// AI is the 'ai' side-panel tab now; the button's active state derives from it.
	const aiPanelOpen = $derived(panelView === 'ai');

	// Dropdown state is local to the meta bar; opening one closes the other.
	let actionsOpen = $state(false);
	let panelsMenuOpen = $state(false);

	function closeAllMenus() {
		actionsOpen = false;
		panelsMenuOpen = false;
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
		if (e.key === 'Escape' && (actionsOpen || panelsMenuOpen)) closeAllMenus();
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- Close dropdowns on outside click -->
{#if actionsOpen || panelsMenuOpen}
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

	<button
		class="meta-btn meta-btn--ai"
		class:active={aiPanelOpen}
		onclick={toggleAiPanel}
		aria-label={m.doc_ai_label()}
		aria-pressed={aiPanelOpen}
		title={m.doc_ai_title()}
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
			<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
			<path d="M5 3l.9 2.1L8 6l-2.1.9L5 9l-.9-2.1L2 6l2.1-.9z" />
		</svg>
		<span class="meta-btn__label">{m.doc_ai()}</span>
	</button>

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

	<!-- Panels-Menü: bündelt Inhalt/Verlauf/Rückverweise/Kommentare in EIN
		Dropdown. Klick auf einen Eintrag öffnet direkt den gewählten Panel-Tab. -->
	<div class="panels-wrapper">
		<button
			class="meta-btn meta-btn--panels"
			class:active={panelView !== null || panelsMenuOpen}
			onclick={() => {
				actionsOpen = false;
				panelsMenuOpen = !panelsMenuOpen;
			}}
			aria-haspopup="menu"
			aria-expanded={panelsMenuOpen}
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

		{#if panelsMenuOpen}
			<div class="actions-menu panels-menu" role="menu">
				<button
					class="menu-item"
					class:menu-item--active={panelView === 'toc'}
					role="menuitemradio"
					aria-checked={panelView === 'toc'}
					onclick={() => {
						panelsMenuOpen = false;
						openPanel('toc');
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
					>
						<line x1="3" y1="6" x2="21" y2="6" />
						<line x1="8" y1="12" x2="21" y2="12" />
						<line x1="8" y1="18" x2="21" y2="18" />
					</svg>
					{m.doc_panel_contents()}
				</button>
				<button
					class="menu-item"
					class:menu-item--active={panelView === 'revisions'}
					role="menuitemradio"
					aria-checked={panelView === 'revisions'}
					onclick={() => {
						panelsMenuOpen = false;
						openPanel('revisions');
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
					>
						<circle cx="12" cy="12" r="10" />
						<polyline points="12 6 12 12 16 14" />
					</svg>
					{m.doc_panel_history()}
				</button>
				<button
					class="menu-item"
					class:menu-item--active={panelView === 'backlinks'}
					role="menuitemradio"
					aria-checked={panelView === 'backlinks'}
					onclick={() => {
						panelsMenuOpen = false;
						openPanel('backlinks');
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
					>
						<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
						<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
					</svg>
					<span class="menu-item__label">{m.doc_panel_backlinks()}</span>
					{#if backlinksCount > 0}
						<span class="menu-item__badge">{backlinksCount}</span>
					{/if}
				</button>
				<button
					class="menu-item"
					class:menu-item--active={panelView === 'comments'}
					role="menuitemradio"
					aria-checked={panelView === 'comments'}
					onclick={() => {
						panelsMenuOpen = false;
						openPanel('comments');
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
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
					</svg>
					{m.doc_panel_comments()}
				</button>
				{#if panelView !== null}
					<div class="menu-divider" role="separator"></div>
					<button
						class="menu-item"
						role="menuitem"
						onclick={() => {
							panelsMenuOpen = false;
							closePanel();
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
						>
							<line x1="18" y1="6" x2="6" y2="18" />
							<line x1="6" y1="6" x2="18" y2="18" />
						</svg>
						{m.doc_panels_close()}
					</button>
				{/if}
			</div>
		{/if}
	</div>

	<!-- Actions dropdown -->
	<div class="actions-wrapper">
		<button
			class="meta-btn"
			onclick={() => {
				panelsMenuOpen = false;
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
		/* Keep --z-dropdown so child dropdowns (.actions-menu, .panels-menu) remain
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

	.meta-btn--ai {
		color: var(--color-accent);
		border-color: color-mix(in srgb, var(--color-accent) 35%, transparent);
		background: color-mix(in srgb, var(--color-accent) 6%, transparent);

		&:hover:not(:disabled) {
			background: color-mix(in srgb, var(--color-accent) 12%, transparent);
			color: var(--color-accent);
		}
	}

	.meta-btn__emoji {
		font-size: 15px;
		line-height: 1;
	}

	/* ── Actions & Panels dropdowns ── */
	.actions-wrapper,
	.panels-wrapper {
		position: relative;
	}

	.panels-menu {
		/* Etwas breiter als das Aktionen-Menü, damit "Rückverweise (12)" nicht umbricht. */
		min-width: 200px;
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

	.menu-item__label {
		flex: 1;
	}

	.menu-item__badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 20px;
		height: 20px;
		padding: 0 6px;
		border-radius: 10px;
		background: var(--color-bg-secondary, #f3f4f6);
		color: var(--color-text-secondary, #6b7280);
		font-size: 11px;
		font-weight: 600;
		line-height: 1;
	}

	.menu-item--active .menu-item__badge {
		background: var(--color-accent, #3b82f6);
		color: #fff;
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
