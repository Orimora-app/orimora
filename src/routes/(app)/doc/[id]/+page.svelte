<script lang="ts">
	import { browser } from '$app/env';
	import { invalidate, goto } from '$app/navigation';
	import { onMount, onDestroy } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/stores/toast.svelte.ts';
	import { apiPost, apiPostOrThrow } from '#lib/utils/api.ts';
	import Editor from '#lib/components/editor/Editor.svelte';
	import TableOfContents from '#lib/components/editor/TableOfContents.svelte';
	import DocumentHistoryPanel from '#lib/components/editor/DocumentHistoryPanel.svelte';
	import DocumentHistoryDiff from '#lib/components/editor/DocumentHistoryDiff.svelte';
	import {
		getHistoryDiff,
		type HistoryEntry,
		type HistoryDiff,
	} from '#lib/client/documentHistory.ts';
	import DocSidePanel from '#lib/components/ui/DocSidePanel.svelte';
	import TagPicker from '#lib/components/ui/TagPicker.svelte';
	import EmojiPicker from '#lib/components/ui/EmojiPicker.svelte';
	import Modal from '#lib/components/ui/Modal.svelte';
	import PresenceAvatars from '#lib/components/editor/PresenceAvatars.svelte';
	import ConnectionStatus from '#lib/components/ui/ConnectionStatus.svelte';
	import AiPanel from '#lib/components/editor/AiPanel.svelte';
	import CommentPanel from '#lib/components/editor/CommentPanel.svelte';
	import NestedDocuments from '#lib/components/doc/NestedDocuments.svelte';
	import RequiredReadingManager from '#lib/components/doc/RequiredReadingManager.svelte';
	import DocMetaBar from '#lib/components/doc/DocMetaBar.svelte';
	import type { Editor as TipTapEditor } from '@tiptap/core';
	import type { CollaborationConnection } from '#lib/components/editor/collaboration-provider.ts';
	import type { PageData } from './$types';
	import { DEFAULT_READING_WPM, estimateReadingMinutes } from '#lib/utils/reading-time.ts';
	import { classifyRelativeUpdate } from '#lib/utils/date.ts';
	import { isTextEntryTarget, rovingIndex } from '#lib/utils/keyboard.ts';
	import { zen } from '#lib/stores/zen.svelte.ts';
	import { DocViewMode } from '#lib/stores/viewMode.svelte.ts';
	import { DocumentSave } from '#lib/stores/documentSave.svelte.ts';
	import { DocPanel, type PanelView } from '#lib/stores/docPanel.svelte.ts';
	import { resolveInitialPanelTab, isPanelView } from '#lib/stores/docPanel.ts';
	import { ResizablePanel } from '#lib/stores/resizablePanel.svelte.ts';
	import { debounce } from '#lib/utils/debounce.ts';
	import { canClient } from '#lib/utils/can.ts';
	import * as m from '#lib/paraglide/messages.js';

	onDestroy(() => zen.exit());

	onMount(() => {
		// Apply the persisted per-document view-mode preference once we are in
		// the browser. Done here (not in the $state initializer) to keep SSR
		// markup deterministic — the server can't see localStorage.
		docViewMode.hydrate();
		docPanelResize.hydrate();

		// Restore the persisted side-panel tab (desktop only — the mobile drawer is
		// transient and opens closed). Done here so SSR markup stays deterministic.
		const desktopMq = window.matchMedia('(min-width: 1024px)');
		isDesktop = desktopMq.matches;
		const onDesktopChange = (e: MediaQueryListEvent) => {
			isDesktop = e.matches;
		};
		desktopMq.addEventListener('change', onDesktopChange);

		const persistedTab = (data.user?.preferences as Record<string, unknown> | undefined)
			?.docPanelTab;
		docPanel.hydrate(resolveInitialPanelTab(persistedTab, isDesktop));
		lastPersistedTab = isPanelView(persistedTab) ? persistedTab : null;
		panelHydrated = true;

		// Save via sendBeacon when page is hidden or unloaded — the debounced
		// fetch may never fire if the user closes the tab quickly.
		function handlePageHide() {
			docSave.sendBeacon();
		}
		function handleVisibilityChange() {
			if (document.visibilityState === 'hidden') {
				docSave.sendBeacon();
			}
		}
		window.addEventListener('pagehide', handlePageHide);
		document.addEventListener('visibilitychange', handleVisibilityChange);
		return () => {
			window.removeEventListener('pagehide', handlePageHide);
			document.removeEventListener('visibilitychange', handleVisibilityChange);
			desktopMq.removeEventListener('change', onDesktopChange);
			// Flush a pending tab-persist so a change <500ms before SPA-nav isn't lost.
			persistPanelTab.flush();
			docPanelResize.dispose();
		};
	});

	let { data }: { data: PageData } = $props();

	let editorInstance = $state<TipTapEditor | null>(null);
	let collabConnection = $state<CollaborationConnection | null>(null);
	// L-4: the merged top bar reports its real height (wraps taller on mobile);
	// drives --editor-sticky-top so the editor toolbar parks right below it.
	let metaBarHeight = $state(60);
	// Side-panel state (which tab is open) lives in DocPanel; AI is just the 'ai'
	// tab. Read-only alias keeps template/script reads as panelView; writes go
	// through docPanel (open/close/toggle) or docPanel.view.
	const docPanel = new DocPanel();
	const panelView = $derived(docPanel.view);
	// Right doc-panel width/resize — shared ResizablePanel hook drives the
	// .doc-shell grid column (--doc-panel-width). Persisted under the same key.
	const docPanelResize = new ResizablePanel({
		storageKey: 'doc-side-panel-width',
		min: 260,
		max: 720,
		initial: 320,
		side: 'right',
	});

	// Persist which side-panel tab is open to user.preferences — desktop only; the
	// mobile drawer is transient. Width stays in localStorage (per-device, P2).
	let isDesktop = $state(false);
	let panelHydrated = false;
	let lastPersistedTab: PanelView | null = null;
	const persistPanelTab = debounce((tab: PanelView | null) => {
		void apiPost('/api/users.preferences', { docPanelTab: tab });
	}, 500);

	$effect(() => {
		const tab = docPanel.view;
		if (!browser || !panelHydrated || !isDesktop) return;
		if (tab === lastPersistedTab) return;
		lastPersistedTab = tab;
		// Don't persist the auto-close that focus mode performs — keep the user's
		// real tab preference so the panel reopens at it after leaving focus mode.
		if (zen.active) return;
		persistPanelTab(tab);
	});

	// Focus mode hides the chrome; close the right panel too (it would otherwise
	// keep its grid column). The persist guard above keeps the saved tab intact,
	// and DocPanel remembers the last tab for the meta-bar toggle on exit.
	$effect(() => {
		if (zen.active && docPanel.view !== null) docPanel.close();
	});

	function handleTabKeydown(e: KeyboardEvent) {
		if (!panelView) return;
		const next = rovingIndex(docPanel.tabs.indexOf(panelView), docPanel.tabs.length, e.key);
		if (next === null) return;
		e.preventDefault();
		const tab = docPanel.tabs[next];
		if (!tab) return;
		openPanel(tab);
		document.getElementById(`panel-tab-${tab}`)?.focus();
	}

	// Side-panel tab labels by view — the tab strip renders from docPanel.tabs so
	// DOM order stays in lockstep with the keyboard-nav order.
	function tabLabel(view: PanelView): string {
		switch (view) {
			case 'toc':
				return m.doc_panel_contents();
			case 'history':
				return m.doc_history_tab();
			case 'backlinks':
				return m.doc_panel_backlinks();
			case 'comments':
				return m.doc_panel_comments();
			case 'ai':
				return m.doc_panel_ai();
		}
	}
	let pendingComment = $state<{ commentId: string; anchorText: string } | null>(null);

	// Rich history diff (inline/split) shown as a full-screen layer over the editor,
	// opened from the History panel — either for a timeline entry (state before the
	// burst ↔ after) or for a checkpoint ("changes since here" ↔ current). The editor
	// unmounts while the layer is up and remounts on close (editorMountKey + {#key}).
	interface DiffRequest {
		fromSeq: number;
		toSeq: number;
		fromLabel: string;
		toLabel: string;
		toAuthor: string | null;
		toDate: string | null;
	}
	let diffReq = $state<DiffRequest | null>(null);
	let diffData = $state<HistoryDiff | null>(null);
	let diffLoading = $state(false);
	let diffError = $state<string | null>(null);
	const showDiffLayer = $derived(diffReq !== null);

	async function openDiff(req: DiffRequest): Promise<void> {
		diffReq = req;
		diffData = null;
		diffError = null;
		diffLoading = true;
		try {
			diffData = await getHistoryDiff(data.document.id, req.fromSeq, req.toSeq, 'inline');
		} catch (err) {
			diffError = err instanceof Error ? err.message : m.doc_history_action_failed();
		} finally {
			diffLoading = false;
		}
	}

	// Timeline entry: diff the burst (state before its first update ↔ at its end).
	function openEntryDiff(entry: HistoryEntry, toVersion: number, fromVersion: number): void {
		void openDiff({
			fromSeq: entry.fromSeq,
			toSeq: entry.toSeq,
			fromLabel: `v${fromVersion}`,
			toLabel: `v${toVersion}`,
			toAuthor: entry.authorName,
			toDate: entry.endedAt,
		});
	}

	// Checkpoint: diff the checkpoint state ↔ the current head (changes since here).
	function openCheckpointDiff(label: string, atSeq: number, currentMaxSeq: number): void {
		void openDiff({
			fromSeq: atSeq + 1,
			toSeq: currentMaxSeq,
			fromLabel: label,
			toLabel: m.diff_current_version(),
			toAuthor: null,
			toDate: null,
		});
	}

	function closeHistoryDiff() {
		diffReq = null;
		diffData = null;
		diffError = null;
	}

	let wasDiffLayer = false;
	$effect(() => {
		if (showDiffLayer) {
			editorInstance = null;
			wasDiffLayer = true;
		} else if (wasDiffLayer) {
			wasDiffLayer = false;
			editorMountKey++;
		}
	});

	// Thin delegating handlers — panel state lives in DocPanel.
	function openPanel(view: PanelView) {
		docPanel.open(view);
	}

	function closePanel() {
		docPanel.close();
	}

	function toggleAiPanel() {
		docPanel.toggleAi();
	}

	let scrollToCommentId = $state<string | null>(null);

	function handleAddComment(commentId: string, anchorText: string) {
		pendingComment = { commentId, anchorText };
		openPanel('comments');
	}

	function handleCommentClick(commentId: string) {
		scrollToCommentId = null;
		openPanel('comments');
		requestAnimationFrame(() => {
			scrollToCommentId = commentId;
		});
	}

	function handleDeleteCommentMark(commentId: string) {
		editorInstance?.chain().focus().removeCommentMarkById(commentId).run();
	}

	function handleCancelPendingComment() {
		if (pendingComment && editorInstance) {
			editorInstance.chain().focus().unsetCommentMark().run();
		}
		pendingComment = null;
	}

	let trackedDocId = $state(data.document.id);
	let editorMountKey = $state(0);
	let title = $state(data.document.title ?? '');
	let emoji = $state(data.document.emoji ?? '');
	let showDeleteConfirm = $state(false);
	let showMoveModal = $state(false);
	// Debounced title/content persistence, the in-flight sequence guard, the
	// pagehide beacon and Cmd/Ctrl+S force-save live in DocumentSave.
	const docSave = new DocumentSave(data.document.id);
	// Read-only alias so template/derived reads stay `pendingContent`; writes go
	// through docSave (queueContent/forceSave/reset).
	const pendingContent = $derived(docSave.pendingContent);
	let starredOverride = $state<boolean | null>(null);
	let starLoading = $state(false);
	let publishedAt = $state<Date | string | null>(data.document.publishedAt);
	let moveCollectionId = $state<string>(data.document.collectionId ?? '');
	let fullWidthOverride = $state<boolean | null>(null);
	// View mode (read/edit), persisted per-document — see #lib/stores/viewMode.
	// Reactive wrapper, instantiated per document and re-bound on navigation
	// (syncTo). The stored preference is applied browser-side in onMount (hydrate)
	// to keep SSR markup deterministic.
	const docViewMode = new DocViewMode(data.document.id, !!data.document.publishedAt);
	// Read-only alias so template/script reads stay `viewMode`; all writes go
	// through docViewMode (set/toggle/hydrate/syncTo).
	const viewMode = $derived(docViewMode.readMode);
	/*
	 * Publish-state confirmation. `null` means no dialog is shown; otherwise
	 * the boolean is the *target* state the user is confirming (true = move
	 * to published, false = move back to draft). Both directions confirm —
	 * unpublishing is destructive (loss of visibility, broken share links in
	 * the worst case) and publishing is too (suddenly team-wide visible).
	 */
	let publishConfirm = $state<{ target: boolean } | null>(null);
	let publishSubmitting = $state(false);
	// Required-reading banner + assign modal live in RequiredReadingManager; the
	// page only holds the open-flag the actions-menu trigger toggles.
	let requiredReadingOpen = $state(false);

	// ADR 0004 Phase 1.3 — was `data.user?.role === 'admin'`. The deprecated
	// proxy `role === 'admin'` was already broken on this page: it gated the
	// "Required reading" admin action, which is governed by the
	// `settings.required_reading` capability — not generic "admin". Cap-precise
	// now: anyone holding the capability sees the action, even on custom groups.
	const isAdmin = $derived(canClient(data.capabilities ?? [], 'settings.required_reading'));
	const canWrite = $derived(canClient(data.capabilities ?? [], 'document.create'));
	/*
	 * NestedDocuments rendering is now driven *only* by user preference, not
	 * heuristics on the body text. The previous mode-switching ("empty doc =
	 * grid above; doc with content = list below") felt random because the
	 * placement flipped while you were typing. Users now choose their position
	 * once in Profile settings (`nestedDocsPosition`).
	 *
	 * 'top'    → grid above editor (Overview-style)
	 * 'bottom' → list below editor (footer-style)
	 *
	 * We still render nothing when the document has no children — there's
	 * nothing to show, and an empty "+ add" button at the bottom of every
	 * empty doc was the source of the "phantom section" bug report.
	 */
	const hasChildren = $derived((data.childDocuments?.length ?? 0) > 0);
	const nestedDocsPosition = $derived(data.nestedDocsPosition ?? 'top');
	const showNestedDocs = $derived(hasChildren);
	const isFullWidth = $derived(
		fullWidthOverride !== null ? fullWidthOverride : (data.document.fullWidth ?? false)
	);
	const isPublished = $derived(!!publishedAt);

	const starred = $derived(starredOverride !== null ? starredOverride : data.starred);

	const bodyTextForReading = $derived((pendingContent?.text ?? data.document.text ?? '').trim());
	const readingMinutes = $derived(estimateReadingMinutes(bodyTextForReading));
	const readingTimeLabel = $derived(
		readingMinutes === 0
			? null
			: readingMinutes === 1
				? m.doc_reading_time_label_one()
				: m.doc_reading_time_label_many({ minutes: String(readingMinutes) })
	);

	// Reset local state when navigating to a different document.
	// editorInstance resets automatically via {#key} remount.
	$effect(() => {
		if (data.document.id !== trackedDocId) {
			trackedDocId = data.document.id;
			title = data.document.title ?? '';
			emoji = data.document.emoji ?? '';
			publishedAt = data.document.publishedAt;
			starredOverride = null;
			fullWidthOverride = null;
			docViewMode.syncTo(data.document.id, !!data.document.publishedAt);
			zen.exit();
			docSave.reset(data.document.id);
			// The side-panel view (which tab is open / closed) is a GLOBAL, persisted
			// preference — keep it across document navigation. Do NOT close here:
			// closing fired the persist effect with `null` and wiped the saved tab for
			// every document (the "new doc → closed, old doc now closed too" bug). The
			// panel CONTENT is keyed on the document id below, so it reloads for the
			// new doc while the panel stays open on the same tab.
			pendingComment = null;
			scrollToCommentId = null;
			// NOTE: do NOT set `editorInstance = null` here.
			// `{#key data.document.id}` in the template already unmounts the old
			// Editor and mounts a new one, which `bind:editor={editorInstance}`
			// rewires correctly. Reset effects run AFTER the {#key}-driven mount
			// (Svelte 5: DOM updates flush before $effects), so writing
			// `editorInstance = null` here propagates back through the bind into
			// the freshly-mounted child's `editor = $bindable(null)` slot,
			// nulling the just-created TipTap instance reference.
			//
			// Symptoms when this line was active:
			// - Bubble-menu / table-menu buttons clicked after a doc switch see
			//   `editor=null` in their onclick handlers and silently no-op.
			// - The setEditable $effect, guarded by `if (editor)`, stops firing
			//   on viewMode toggles, so the toolbar/text becomes unclickable
			//   even though the visible Lese/Bearbeiten button toggles.
		}
	});

	function handleTitleInput(e: Event) {
		const input = e.currentTarget as HTMLTextAreaElement;
		title = input.value;
		docSave.queueTitle(input.value);
	}

	/**
	 * Auto-grow the title <textarea> to fit its content, so a long title wraps to
	 * multiple lines within the content width instead of being clipped on one line
	 * (the old single-line <input> behaviour). `use:autosizeTitle={title}` re-runs
	 * the measurement whenever the title changes (doc switch, collab update).
	 */
	function autosizeTitle(node: HTMLTextAreaElement, _title: string) {
		const resize = () => {
			node.style.height = 'auto';
			node.style.height = `${node.scrollHeight}px`;
		};
		resize();
		node.addEventListener('input', resize);
		return {
			// Re-measure when the bound title changes (doc switch, collab update).
			update: (_next: string) => resize(),
			destroy: () => node.removeEventListener('input', resize),
		};
	}

	function handleTitleKeydown(e: KeyboardEvent) {
		// A title is a single logical line; Enter must not insert a newline. Move
		// focus into the document body instead.
		if (e.key === 'Enter') {
			e.preventDefault();
			editorInstance?.commands.focus();
		}
	}

	/** Relative "updated …" label for the meta line under the title (moved out of
	 *  the merged top bar). */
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

	/**
	 * Persists the document icon immediately (discrete action, not debounced).
	 * Optimistic: updates local state first, reverts on failure. Invalidates
	 * `app:collections` so the sidebar doctree reflects the new icon.
	 */
	async function saveEmoji(next: string): Promise<void> {
		const prev = emoji;
		if (next === prev) return;
		emoji = next;
		try {
			const res = await fetch('/api/documents.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					id: data.document.id,
					emoji: next === '' ? null : next,
				}),
			});
			if (!res.ok) throw new Error('Failed to save icon');
			await invalidate('app:collections');
		} catch {
			emoji = prev;
			toast.error(m.doc_icon_save_failed());
		}
	}

	function handleEditorUpdate(content: object, text: string) {
		docSave.queueContent(content, text);
	}

	function handleForceSave() {
		docSave.forceSave(title);
	}

	async function toggleFullWidth(): Promise<void> {
		const next = !isFullWidth;
		fullWidthOverride = next;
		try {
			await fetch('/api/documents.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: data.document.id, fullWidth: next }),
			});
		} catch {
			fullWidthOverride = isFullWidth ? next : !next;
		}
	}

	function setViewMode(next: boolean): void {
		if (next === docViewMode.readMode) return;
		docViewMode.set(next);
		if (!next && editorInstance) {
			// Switching into edit mode: pull focus to the title so users can
			// start typing immediately without an extra click.
			setTimeout(() => {
				document.querySelector<HTMLInputElement>('.doc-title-input')?.focus();
			}, 50);
		}
	}

	function toggleViewMode(): void {
		setViewMode(!viewMode);
	}

	async function toggleStar(): Promise<void> {
		if (starLoading) return;
		starLoading = true;
		const endpoint = starred ? '/api/stars.delete' : '/api/stars.create';
		try {
			const json = await apiPost(endpoint, { documentId: data.document.id });
			if (json.ok) {
				starredOverride = !starred;
				await invalidate('app:collections');
			}
		} catch {
			// best-effort
		} finally {
			starLoading = false;
		}
	}

	function requestPublishChange(target: boolean): void {
		const isPublished = !!publishedAt;
		if (target === isPublished) return;
		publishConfirm = { target };
	}

	async function confirmPublishChange(): Promise<void> {
		if (!publishConfirm || publishSubmitting) return;
		publishSubmitting = true;
		try {
			const result = await apiPostOrThrow<{ publishedAt: string | null }>(
				'/api/documents.publish',
				{ id: data.document.id }
			);
			publishedAt = result.publishedAt ?? null;
			await invalidate('app:collections');
			toast.success(publishedAt ? m.doc_toast_published() : m.doc_toast_unpublished());
			publishConfirm = null;
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_toast_publish_failed());
		} finally {
			publishSubmitting = false;
		}
	}

	async function handleArchive(): Promise<void> {
		try {
			await apiPostOrThrow('/api/documents.archive', { id: data.document.id });
			toast.success(m.doc_toast_archived());
			await invalidate('app:collections');
			await goto('/home');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_toast_archive_failed());
		}
	}

	async function handleDuplicate(): Promise<void> {
		try {
			const result = await apiPostOrThrow<{ id: string }>('/api/documents.duplicate', {
				id: data.document.id,
			});
			await invalidate('app:collections');
			toast.success(m.doc_toast_duplicated());
			await goto(`/doc/${result.id}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_toast_duplicate_failed());
		}
	}

	async function handleMove(): Promise<void> {
		showMoveModal = false;
		try {
			await apiPostOrThrow('/api/documents.move', {
				id: data.document.id,
				collectionId: moveCollectionId || null,
				parentDocumentId: null,
			});
			await invalidate('app:collections');
			toast.success(m.doc_toast_moved());
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_toast_move_failed());
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		const mod = e.metaKey || e.ctrlKey;
		if (mod && e.shiftKey && e.key === 'k') {
			e.preventDefault();
			toggleAiPanel();
			return;
		}
		if (mod && e.key === 's') {
			e.preventDefault();
			handleForceSave();
		}
		// 'e' key outside of text inputs/editor → toggle edit mode
		if (e.key === 'e' && !e.metaKey && !e.ctrlKey && !e.altKey) {
			if (!isTextEntryTarget(e.target)) {
				e.preventDefault();
				toggleViewMode();
			}
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<div
	class="doc-shell"
	class:panel-open={panelView !== null}
	class:resizing={docPanelResize.resizing}
	style="--doc-panel-width: {docPanelResize.width}px"
>
	<div
		class="doc-page"
		class:full-width={isFullWidth}
		class:zen-active={zen.active}
		style="--editor-sticky-top: {metaBarHeight}px"
	>
		{#if zen.active}
			<div class="zen-controls">
				<span class="zen-save-status">
					{#if pendingContent}
						{m.editor_saving()}
					{:else}
						{m.editor_saved()}
					{/if}
				</span>
				{#if collabConnection}
					<PresenceAvatars provider={collabConnection.provider} />
				{/if}
				<button
					class="zen-exit-btn"
					onclick={() => zen.exit()}
					aria-label={m.editor_zen_exit_label()}
					title={m.editor_zen_exit()}
				>
					<svg
						width="16"
						height="16"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						aria-hidden="true"
					>
						<line x1="18" y1="6" x2="6" y2="18"></line>
						<line x1="6" y1="6" x2="18" y2="18"></line>
					</svg>
				</button>
			</div>
		{/if}

		<!-- Breadcrumb (+ live presence) — injected as the leftmost element of the
	     merged top bar (DocMetaBar), which owns sticky positioning + zen hiding.
	     Reading time/author moved to the meta line under the title. -->
		{#snippet breadcrumbBar()}
			{#if data.breadcrumb.length > 0}
				<nav class="breadcrumb" aria-label={m.doc_breadcrumb_label()}>
					{#each data.breadcrumb as crumb, i (crumb.id)}
						{#if i > 0}
							<span class="breadcrumb-sep" aria-hidden="true">/</span>
						{/if}
						{#if crumb.type === 'collection'}
							<a href="/home" class="breadcrumb-item breadcrumb-collection">
								{crumb.title}
							</a>
						{:else}
							<a href="/doc/{crumb.id}" class="breadcrumb-item">{crumb.title}</a>
						{/if}
					{/each}
					<span class="breadcrumb-sep" aria-hidden="true">/</span>
					<span class="breadcrumb-current" aria-current="page">
						{title || m.doc_untitled()}
					</span>
				</nav>
			{/if}
			<PresenceAvatars provider={collabConnection?.provider ?? null} />
		{/snippet}

		<!-- Page body. No internal scroll container — the surrounding
	     .main-content (in (app)/+layout.svelte) is the sole scroll
	     parent, so we don't double-stack overflow:auto containers (iOS
	     Safari rubber-bands awkwardly with nested scrolls). The sticky
	     breadcrumb bar above is `position: sticky; top: 0` relative to
	     .main-content; the editor toolbar inside Editor.svelte sticks
	     to `top: var(--editor-sticky-top)` so it parks directly under
	     the breadcrumb bar instead of overlapping it. -->
		{#key data.document.id}
			<DocMetaBar
				documentId={data.document.id}
				{isPublished}
				{viewMode}
				{emoji}
				{canWrite}
				{isAdmin}
				{isFullWidth}
				{starred}
				{starLoading}
				{panelView}
				backlinksCount={data.backlinks.length}
				breadcrumb={breadcrumbBar}
				{requestPublishChange}
				{setViewMode}
				{saveEmoji}
				togglePanel={() => docPanel.toggleOpen()}
				{toggleStar}
				{toggleFullWidth}
				{handleDuplicate}
				{handleArchive}
				onMove={() => (showMoveModal = true)}
				onRequiredReadingOpen={() => (requiredReadingOpen = true)}
				onDelete={() => (showDeleteConfirm = true)}
				onHeightChange={(px) => (metaBarHeight = px)}
			/>
		{/key}

		<div class="doc-header">
			<div class="doc-header__inner">
				<div class="doc-title-row">
					{#if emoji}
						{#if canWrite && !viewMode}
							<EmojiPicker value={emoji} align="start" onValueChange={saveEmoji}>
								{#snippet trigger({ props })}
									<button
										{...props}
										type="button"
										class="doc-title-emoji"
										aria-label={m.doc_icon_change()}
										title={m.doc_icon_change()}
									>
										{emoji}
									</button>
								{/snippet}
							</EmojiPicker>
						{:else}
							<span
								class="doc-title-emoji doc-title-emoji--static"
								aria-hidden="true"
							>
								{emoji}
							</span>
						{/if}
					{:else if canWrite && !viewMode}
						<EmojiPicker value={emoji} align="start" onValueChange={saveEmoji}>
							{#snippet trigger({ props })}
								<button
									{...props}
									type="button"
									class="doc-title-add-icon"
									aria-label={m.doc_icon_add()}
									title={m.doc_icon_add()}
								>
									<svg
										width="20"
										height="20"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										stroke-linejoin="round"
										aria-hidden="true"
									>
										<circle cx="12" cy="12" r="10"></circle>
										<path d="M8 14s1.5 2 4 2 4-2 4-2"></path>
										<line x1="9" y1="9" x2="9.01" y2="9"></line>
										<line x1="15" y1="9" x2="15.01" y2="9"></line>
									</svg>
								</button>
							{/snippet}
						</EmojiPicker>
					{/if}

					{#if viewMode}
						<h1 class="doc-title-view">{title || m.doc_untitled()}</h1>
					{:else}
						<textarea
							class="doc-title-input"
							rows="1"
							value={title}
							oninput={handleTitleInput}
							onkeydown={handleTitleKeydown}
							use:autosizeTitle={title}
							placeholder={m.doc_untitled()}
							aria-label={m.doc_title_label()}></textarea>
					{/if}
				</div>
				<TagPicker documentId={data.document.id} initialTags={data.documentTags} />
				<div class="doc-metaline">
					<span>{formatUpdatedAt(data.document.updatedAt)}</span>
					{#if data.document.lastModifiedByName}
						<span class="doc-metaline__sep" aria-hidden="true">·</span>
						<span>{m.doc_updated_by({ name: data.document.lastModifiedByName })}</span>
					{/if}
					{#if readingTimeLabel}
						<span class="doc-metaline__sep" aria-hidden="true">·</span>
						<span
							title={m.doc_reading_time_title({ wpm: String(DEFAULT_READING_WPM) })}
						>
							{readingTimeLabel}
						</span>
					{/if}
				</div>
			</div>
		</div>

		{#key data.document.id}
			<div class="doc-required-reading">
				<div class="doc-required-reading__inner">
					<RequiredReadingManager
						bind:assignOpen={requiredReadingOpen}
						documentId={data.document.id}
						status={data.requiredDocStatus}
						assignment={data.requiredDocAssignment}
						groups={data.groups ?? []}
						{isAdmin}
					/>
				</div>
			</div>
		{/key}

		{#if showNestedDocs && nestedDocsPosition === 'top'}
			<NestedDocuments
				documents={data.childDocuments ?? []}
				parentId={data.document.id}
				collectionId={data.document.collectionId}
				{canWrite}
				mode="grid"
			/>
		{/if}

		<div class="doc-content">
			<div class="doc-content-stack">
				{#if showDiffLayer && diffReq}
					{@const dr = diffReq}
					<div
						class="doc-history-diff-layer"
						role="region"
						aria-label={m.doc_diff_region()}
					>
						{#if diffLoading}
							<div class="doc-history-diff-layer__state">
								<div
									class="doc-history-diff-spinner"
									aria-label={m.doc_diff_loading_label()}
								></div>
								<span>{m.doc_diff_loading()}</span>
							</div>
						{:else if diffError}
							<div
								class="doc-history-diff-layer__state doc-history-diff-layer__state--error"
							>
								<p>{diffError}</p>
								<button
									type="button"
									class="doc-history-diff-retry"
									onclick={() => openDiff(dr)}
								>
									{m.doc_diff_retry()}
								</button>
							</div>
						{:else if diffData && diffData.view === 'inline'}
							<div class="doc-history-diff-fill">
								<DocumentHistoryDiff
									parts={diffData.parts}
									fromLabel={dr.fromLabel}
									toLabel={dr.toLabel}
									toAuthor={dr.toAuthor}
									toDate={dr.toDate}
									onclose={closeHistoryDiff}
								/>
							</div>
						{/if}
					</div>
				{:else}
					<ConnectionStatus provider={collabConnection?.provider ?? null} />
					{#key `${data.document.id}-${editorMountKey}`}
						<Editor
							content={data.document.content as object | null}
							editable={!viewMode && data.canEdit}
							documentId={data.document.id}
							blockFocusHighlight={data.editorBlockFocusHighlight}
							fullWidth={isFullWidth}
							collabUrl={data.collabUrl}
							collabUser={data.collabUser}
							onUpdate={handleEditorUpdate}
							onAddComment={handleAddComment}
							onCommentClick={handleCommentClick}
							bind:editor={editorInstance}
							bind:collabConnection
						/>
					{/key}
				{/if}
			</div>
		</div>

		{#if showNestedDocs && nestedDocsPosition === 'bottom'}
			<NestedDocuments
				documents={data.childDocuments ?? []}
				parentId={data.document.id}
				collectionId={data.document.collectionId}
				{canWrite}
				mode="list"
			/>
		{/if}
	</div>

	<DocSidePanel
		open={panelView !== null}
		onclose={closePanel}
		width={docPanelResize.width}
		resizeMin={260}
		resizeMax={720}
		resizing={docPanelResize.resizing}
		onResizeStart={(e) => docPanelResize.start(e)}
		onResizeKey={(e) => docPanelResize.handleKeydown(e)}
	>
		{#snippet tabs()}
			{#snippet tabIcon(view: PanelView)}
				{#if view === 'toc'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						aria-hidden="true"
					>
						<line x1="3" y1="6" x2="21" y2="6"></line>
						<line x1="8" y1="12" x2="21" y2="12"></line>
						<line x1="8" y1="18" x2="21" y2="18"></line>
					</svg>
				{:else if view === 'history'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M3 3v5h5"></path>
						<path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"></path>
						<path d="M12 7v5l4 2"></path>
					</svg>
				{:else if view === 'backlinks'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						aria-hidden="true"
					>
						<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"
						></path>

						<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
						></path>
					</svg>
				{:else if view === 'comments'}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
						></path>
					</svg>
				{:else}
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M9 3l1.5 4.5L15 9l-4.5 1.5L9 15l-1.5-4.5L3 9z"></path>

						<path d="M17.5 13l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z"></path>
					</svg>
				{/if}
			{/snippet}
			{#each docPanel.tabs as view (view)}
				<button
					id="panel-tab-{view}"
					class="panel-tab"
					class:panel-tab--active={panelView === view}
					onclick={() => (docPanel.view = view)}
					onkeydown={handleTabKeydown}
					type="button"
					role="tab"
					aria-selected={panelView === view}
					aria-controls="panel-tabpanel-{view}"
					tabindex={panelView === view ? 0 : -1}
				>
					{@render tabIcon(view)}
					<span class="panel-tab__label">{tabLabel(view)}</span>
					{#if view === 'backlinks' && data.backlinks.length > 0}
						<span class="panel-tab-badge">{data.backlinks.length}</span>
					{/if}
				</button>
			{/each}
		{/snippet}
		{#snippet children()}
			<!-- Keyed on the document id so the panel content (comments/history/AI,
			     which load on mount) refreshes when navigating to another doc, while
			     the panel itself stays open on the same tab (global preference). -->
			{#key data.document.id}
				{#if panelView === 'toc'}
					<div id="panel-tabpanel-toc" role="tabpanel" aria-labelledby="panel-tab-toc">
						<TableOfContents editor={editorInstance} />
					</div>
				{:else if panelView === 'history'}
					<div
						id="panel-tabpanel-history"
						role="tabpanel"
						aria-labelledby="panel-tab-history"
					>
						<DocumentHistoryPanel
							documentId={data.document.id}
							oncompare={openEntryDiff}
							oncomparecheckpoint={openCheckpointDiff}
							onrestore={async () => {
								await invalidate('app:document');
								title = data.document.title ?? '';
								editorMountKey++;
							}}
						/>
					</div>
				{:else if panelView === 'backlinks'}
					<div
						id="panel-tabpanel-backlinks"
						role="tabpanel"
						aria-labelledby="panel-tab-backlinks"
						class="backlinks-panel"
					>
						{#if data.backlinks.length === 0}
							<p class="backlinks-empty">{m.doc_backlinks_empty()}</p>
						{:else}
							<ul class="backlinks-list" role="list">
								{#each data.backlinks as link (link.id)}
									<li>
										<a href="/doc/{link.id}" class="backlink-item">
											<span class="backlink-emoji" aria-hidden="true">
												{link.emoji ?? '📄'}
											</span>
											<span class="backlink-title">{link.title}</span>
										</a>
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				{:else if panelView === 'comments'}
					<div
						id="panel-tabpanel-comments"
						role="tabpanel"
						aria-labelledby="panel-tab-comments"
					>
						<CommentPanel
							documentId={data.document.id}
							currentUserId={data.user.id}
							{pendingComment}
							{scrollToCommentId}
							onCancelPending={handleCancelPendingComment}
							onDeleteMark={handleDeleteCommentMark}
						/>
					</div>
				{/if}

				<!-- AI stays mounted (hidden when inactive) so an in-flight stream and the
				 typed prompt survive switching to another tab. Other tabs use {#if}. -->
				<div
					id="panel-tabpanel-ai"
					class="ai-tabpanel"
					role="tabpanel"
					aria-labelledby="panel-tab-ai"
					hidden={panelView !== 'ai'}
				>
					<AiPanel
						editor={editorInstance}
						active={panelView === 'ai'}
						onClose={closePanel}
					/>
				</div>
			{/key}
		{/snippet}
	</DocSidePanel>
</div>

<Modal
	open={showDeleteConfirm}
	title={m.doc_delete_title()}
	description={m.doc_delete_description()}
	onclose={() => (showDeleteConfirm = false)}
>
	{#snippet actions()}
		<button class="btn-cancel" onclick={() => (showDeleteConfirm = false)}>{m.cancel()}</button>

		<form method="POST" action="?/delete" use:enhance>
			<button type="submit" class="btn-delete">{m.doc_delete()}</button>
		</form>
	{/snippet}
</Modal>

<Modal
	open={showMoveModal}
	title={m.doc_move_title()}
	description={m.doc_move_description()}
	onclose={() => (showMoveModal = false)}
>
	{#snippet children()}
		<div class="move-field">
			<label for="move-collection" class="move-label">{m.doc_move_collection_label()}</label>
			<select id="move-collection" class="form-select" bind:value={moveCollectionId}>
				<option value="">{m.doc_move_no_collection()}</option>
				{#each data.collections ?? [] as col (col.id)}
					<option value={col.id}>{col.name}</option>
				{/each}
			</select>
		</div>
	{/snippet}
	{#snippet actions()}
		<button class="btn-cancel" onclick={() => (showMoveModal = false)}>{m.cancel()}</button>

		<button class="btn-confirm" onclick={handleMove}>{m.doc_move_action()}</button>
	{/snippet}
</Modal>

<Modal
	open={publishConfirm !== null}
	title={publishConfirm?.target
		? m.doc_status_confirm_publish_title()
		: m.doc_status_confirm_unpublish_title()}
	description={publishConfirm?.target
		? m.doc_status_confirm_publish_body()
		: m.doc_status_confirm_unpublish_body()}
	onclose={() => {
		if (!publishSubmitting) publishConfirm = null;
	}}
>
	{#snippet actions()}
		<button
			class="btn-cancel"
			disabled={publishSubmitting}
			onclick={() => (publishConfirm = null)}
		>
			{m.cancel()}
		</button>

		<button
			class="btn-confirm"
			class:btn-confirm--danger={publishConfirm?.target === false}
			disabled={publishSubmitting}
			onclick={confirmPublishChange}
		>
			{publishConfirm?.target
				? m.doc_status_confirm_publish_cta()
				: m.doc_status_confirm_unpublish_cta()}
		</button>
	{/snippet}
</Modal>

<style>
	.doc-page {
		display: flex;
		flex-direction: column;
		/* The document column is the paper surface (heading + body); the beige
		   chrome is the sidebar, the right panel and the sticky top bar (which
		   keeps its own --color-bg). */
		background: var(--bg-surface);
		/*
		 * Use min-height (not height) so a long document can grow past
		 * the viewport and let .main-content do the scrolling. We deliberately
		 * stick to `min-height: 100%` (parent grid cell already resolves to
		 * 100dvh - topbar via .app-shell) instead of an absolute `100dvh`,
		 * which would over-shoot by the topbar height and trigger nested
		 * scrolling. iOS Safari address-bar collapse/expand is handled
		 * because .app-shell uses dvh at the root.
		 */
		min-height: 100%;

		/*
		 * Sticky-offset for the editor toolbar = the merged top bar's height.
		 * The page sets this inline from DocMetaBar's reported height (L-4), so it
		 * tracks the bar wrapping taller on mobile. This 60px is just the SSR /
		 * pre-hydration fallback (matches the desktop single-row bar).
		 */
		--editor-sticky-top: 60px;
	}

	/* Document shell grid: content column + collapsible right-panel column.
	   Opening the panel grows the column (content shrinks natively); closing
	   collapses it to 0. Column width is driven by the ResizablePanel hook
	   (--doc-panel-width). Replaces the old fixed-overlay + padding-right trick. */
	.doc-shell {
		display: grid;
		grid-template-columns: minmax(0, 1fr) var(--doc-panel-col, 0px);
		transition: grid-template-columns 0.22s cubic-bezier(0.4, 0, 0.2, 1);
		min-height: 100%;
	}

	.doc-shell.panel-open {
		--doc-panel-col: var(--doc-panel-width, 320px);
	}

	/* No column animation while dragging the resize handle (avoids lag). */
	.doc-shell.resizing {
		transition: none;
	}

	/* Mobile: the panel is a fixed drawer (handled in DocSidePanel); no grid column. */
	@media (max-width: 1023px) {
		.doc-shell {
			display: block;
		}
	}

	/* ── View mode title ── */
	.doc-title-view {
		flex: 1;
		font-size: 2.5rem;
		font-weight: 700;
		line-height: 1.2;
		margin: 0;
		padding: 0;
		color: var(--text-primary, #1a1a1a);
		font-family: var(--font-reading, var(--font-sans));
		word-break: break-word;
	}

	@media (max-width: 767px) {
		.doc-title-view {
			font-size: 1.75rem;
		}
	}

	/* Breadcrumb — leftmost element of the merged top bar (DocMetaBar owns the
	   bar's sticky/background). Stays on one line; the current title ellipsises
	   instead of pushing the action cluster off the edge. */
	.breadcrumb {
		display: flex;
		align-items: center;
		flex-wrap: nowrap;
		gap: 2px;
		flex: 0 1 auto;
		min-width: 0;
		margin: 0;
		font-size: 12px;
		color: var(--color-text-tertiary, #9ca3af);
	}

	/* Meta line under the title: relative updated time · author · reading time
	   (moved out of the merged top bar). */
	.doc-metaline {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 6px;
		font-size: 12px;
		line-height: 1.3;
		color: var(--color-text-tertiary, #9ca3af);
		font-variant-numeric: tabular-nums;
	}

	.doc-metaline__sep {
		opacity: 0.6;
	}

	.breadcrumb-sep {
		color: var(--color-text-tertiary, #9ca3af);
		opacity: 0.5;
		margin: 0 2px;
	}

	.breadcrumb-item {
		color: var(--color-text-tertiary, #9ca3af);
		text-decoration: none;
		border-radius: 3px;
		padding: 1px 3px;
		transition:
			color var(--transition-fast),
			background var(--transition-fast);
		max-width: 160px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;

		&:hover {
			color: var(--color-text, #1a1a1a);
			background: var(--color-bg-secondary);
		}
	}

	.breadcrumb-collection {
		font-weight: 500;
	}

	.breadcrumb-current {
		color: var(--color-text-secondary, #6b7280);
		padding: 1px 3px;
		max-width: 200px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* ── Title area ── */
	.doc-header {
		/* Title-row surface — transparent by default; the Orimora palette tints it
		   (see --doc-title-bg in tokens.css). Full-bleed across the whole column
		   (like the meta + breadcrumb bars) so the tint reaches both edges; the
		   inner wrapper keeps the title aligned with the body text. */
		background: var(--doc-title-bg);
		flex-shrink: 0;
		width: 100%;
	}

	.doc-header__inner {
		padding: 24px 48px 8px;
		max-width: var(--content-max-width, 616px);
		margin-inline: auto;
		box-sizing: border-box;
	}

	/* Required-reading bar sits in the content column (same width + gutter as the
	   title/body via .doc-header__inner) — a full-width bar within that column, not
	   across the whole pane. The assign Modal is a fixed overlay, unaffected. */
	.doc-required-reading {
		width: 100%;
	}

	.doc-required-reading__inner {
		max-width: var(--content-max-width, 616px);
		margin-inline: auto;
		padding-inline: 48px;
		box-sizing: border-box;
	}

	@media (max-width: 767px) {
		.doc-required-reading__inner {
			padding-inline: 16px;
		}
	}

	.doc-title-row {
		display: flex;
		align-items: center;
		gap: 8px;
		position: relative;
	}

	/* The icon hangs in the left gutter (same slot as the hover add-icon below) so
	   the title text stays flush whether or not an icon is set — setting an icon no
	   longer indents the heading. Mobile keeps it inline (the 16px gutter is too
	   narrow to hold the glyph). */
	.doc-title-emoji {
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		font-size: 2rem;
		line-height: 1;
		border: none;
		border-radius: var(--radius-md, 8px);
		background: transparent;
		font-family: inherit;
		position: absolute;
		left: -48px;
		top: 50%;
		transform: translateY(-50%);
	}

	button.doc-title-emoji {
		min-width: 44px;
		min-height: 44px;
		padding: 0;
		cursor: pointer;
	}

	.doc-title-emoji--static {
		cursor: default;
		padding: 2px;
	}

	button.doc-title-emoji:hover {
		background: var(--color-surface-muted, rgb(0 0 0 / 0.05));
	}

	button.doc-title-emoji:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	@media (max-width: 767px) {
		.doc-title-emoji {
			font-size: 1.5rem;
			/* Narrow gutter can't hold the glyph — keep the emoji inline here. */
			position: static;
			transform: none;
			margin-left: -4px;
		}
	}

	/* "Add icon" affordance: hangs in the left gutter (absolute, out of flow) so
	   it never shifts the title. Fades in on header hover / keyboard focus.
	   Hidden on mobile where the gutter is too narrow — the toolbar button
	   (.meta-btn--icon) covers that case. */
	.doc-title-add-icon {
		position: absolute;
		left: -48px;
		top: 50%;
		transform: translateY(-50%);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 40px;
		height: 40px;
		padding: 0;
		border: none;
		border-radius: var(--radius-md, 8px);
		background: transparent;
		color: var(--text-placeholder, #9ca3af);
		cursor: pointer;
		opacity: 0;
		transition: opacity 0.15s ease;
	}

	.doc-header:hover .doc-title-add-icon,
	.doc-title-add-icon:focus-visible {
		opacity: 1;
	}

	.doc-title-add-icon:hover {
		background: var(--color-surface-muted, rgb(0 0 0 / 0.05));
		color: var(--text-secondary, #6b7280);
	}

	.doc-title-add-icon:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	@media (max-width: 767px) {
		.doc-title-add-icon {
			display: none;
		}
	}

	.doc-title-input {
		flex: 1;
		font-size: 2.5rem;
		font-weight: 700;
		line-height: 1.2;
		border: none;
		outline: none;
		background: transparent;
		color: var(--text-primary, #1a1a1a);
		font-family: var(--font-reading, var(--font-sans));
		width: 100%;
		padding: 0;
		/* <textarea> so a long title wraps within the content width instead of being
		   clipped on one line. JS (autosizeTitle) grows the height to fit; these keep
		   it looking like plain text (no resize grip, no scrollbar, normal wrapping). */
		display: block;
		resize: none;
		overflow: hidden;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		field-sizing: content;
	}

	.doc-title-input::placeholder {
		color: var(--text-placeholder, #9ca3af);
	}

	/* ── Editor content area ──
	   No own scroll (the scroll lives all the way up at .main-content).
	   `flex: 1` lets the editor expand to fill the remaining viewport
	   height when the document is short, so users always have a
	   generous click target into the editor body. When the document
	   is long, the editor naturally overflows and .main-content
	   scrolls. */
	.doc-content {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	/* AI tab fills the panel body; AiPanel handles its own internal scroll. */
	.ai-tabpanel {
		height: 100%;
	}

	.doc-content-stack {
		position: relative;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	.doc-content-stack > :global(.editor-wrapper) {
		flex: 1;
		min-height: 0;
	}

	.doc-history-diff-layer {
		flex: 1;
		min-height: 0;
		/* Paper tone — the diff reads as the document body, not the chrome bars. */
		background: var(--bg-surface);
		/* overflow: clip instead of hidden so position: sticky in
		   DocumentHistoryDiff.revision-diff-banner works relative to
		   .main-content (overflow: hidden creates a scroll ancestor, clip does not). */
		overflow: clip;
		display: flex;
		flex-direction: column;
	}

	.doc-history-diff-fill {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		overflow: clip;
	}

	.doc-history-diff-layer__state {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: var(--space-3);
		padding: var(--space-8);
		color: var(--color-text-secondary);
		font-size: var(--text-sm);
		text-align: center;
	}

	.doc-history-diff-layer__state--error {
		color: var(--color-danger);
	}

	.doc-history-diff-layer__state--error p {
		margin: 0;
		max-width: 320px;
	}

	.doc-history-diff-retry {
		min-height: 44px;
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border);
		background: var(--color-surface);
		color: var(--color-text);
		font-size: var(--text-sm);
		font-weight: var(--font-weight-medium);
		cursor: pointer;
		font-family: inherit;
	}

	.doc-history-diff-retry:hover {
		background: var(--color-bg-secondary);
	}

	.doc-history-diff-spinner {
		width: 28px;
		height: 28px;
		border: 2px solid var(--color-border);
		border-top-color: var(--color-accent);
		border-radius: 50%;
		animation: doc-history-diff-spin 0.7s linear infinite;
	}

	@keyframes doc-history-diff-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.doc-history-diff-spinner {
			animation: none;
			opacity: 0.5;
		}
	}

	/* ── Document reading width ──────────────────────────────────────────────
	   Normal mode: readable column width (720 px), centred inside the content
	   area.  Full-width mode: remove the cap so the text spans the full pane.
	────────────────────────────────────────────────────────────────────────── */
	.doc-content :global(.ProseMirror) {
		max-width: var(--content-max-width, 616px);
		margin-left: auto;
		margin-right: auto;
	}

	.doc-page.full-width .doc-content :global(.ProseMirror) {
		max-width: none;
		margin-left: 0;
		margin-right: 0;
	}

	/* View mode: subtle indication that content is read-only */
	.doc-page:not(.full-width) .doc-content :global(.ProseMirror[contenteditable='false']) {
		cursor: default;
	}

	/* Full-width mode: the title header, the body and the required-reading banner
	   all drop their content cap so they span the pane (the max-width lives on
	   __inner / the wrapper since the full-bleed refactor, not on .doc-header). */
	.doc-page.full-width .doc-header__inner,
	.doc-page.full-width .doc-required-reading__inner {
		max-width: none;
	}

	/* ── Panel tabs (rendered via snippet inside DocSidePanel, need :global) ── */
	:global(.panel-tab) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 5px;
		flex-shrink: 0;
		padding: 6px 10px;
		min-width: 44px;
		min-height: 44px;
		border: none;
		border-radius: 6px;
		background: transparent;
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-secondary, var(--text-secondary, #6b7280));
		cursor: pointer;
		transition:
			background 0.1s,
			color 0.1s;
		font-family: inherit;
	}

	:global(.panel-tab svg) {
		width: 13px;
		height: 13px;
	}

	/* Icon-only by default so all 6 tabs fit a narrow panel (≤~360px) without
	   horizontal scroll; labels appear once the tab strip (container) is wide
	   enough. Container-type lives on .side-panel__tabs (DocSidePanel). */
	:global(.panel-tab__label) {
		display: none;
	}

	@container (min-width: 400px) {
		:global(.panel-tab__label) {
			display: inline;
		}
	}

	:global(.panel-tab:hover) {
		background: var(--color-bg-secondary, var(--bg-hover, rgba(0, 0, 0, 0.06)));
		color: var(--color-text, var(--text-primary, #1a1a1a));
	}

	:global(.panel-tab--active) {
		background: var(--color-accent-subtle, var(--accent-tint, rgba(59, 130, 246, 0.1)));
		color: var(--color-accent, var(--accent, #3b82f6));
	}

	:global(.panel-tab-badge) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 16px;
		height: 16px;
		padding: 0 4px;
		border-radius: 8px;
		background: var(--color-accent, var(--accent, #3b82f6));
		color: #fff;
		font-size: 10px;
		font-weight: 600;
		line-height: 1;
	}

	/* ── Backlinks panel ── */
	.backlinks-panel {
		padding: 4px 0;
	}

	.backlinks-empty {
		padding: 16px 20px;
		font-size: 13px;
		color: var(--color-text-tertiary, var(--text-tertiary, #9ca3af));
		font-style: italic;
		text-align: center;
	}

	.backlinks-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.backlink-item {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 16px;
		border-radius: 6px;
		color: var(--color-text, var(--text-primary, #1a1a1a));
		text-decoration: none;
		font-size: 13px;
		transition: background 0.1s;

		&:hover {
			background: var(--color-bg-secondary, var(--bg-hover, rgba(0, 0, 0, 0.05)));
		}
	}

	.backlink-emoji {
		font-size: 15px;
		flex-shrink: 0;
	}

	.backlink-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Modal action buttons (.btn-cancel/.btn-confirm/.btn-confirm--danger/.btn-delete)
	   and .form-select now live in src/lib/styles/forms.css (@layer components),
	   shared across all dialogs. */

	/* ── Move modal ── */
	.move-field {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.move-label {
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-secondary, #374151);
	}

	/* Required-reading banner, badge, assign-modal form + the generic .form-field/
	   .form-label/.form-input styles moved into RequiredReadingManager.svelte. */

	@media (prefers-reduced-motion: reduce) {
		.delete-btn {
			transition: none;
		}
	}

	/* ── Zen mode ── */

	.zen-hidden {
		display: none !important;
	}

	.zen-controls {
		position: fixed;
		top: 12px;
		right: 16px;
		z-index: var(--z-sticky, 10);
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		opacity: 0.4;
		transition: opacity 0.2s;
	}

	.zen-controls:hover {
		opacity: 1;
	}

	.zen-save-status {
		font-size: 12px;
		color: var(--color-text-tertiary, #9ca3af);
	}

	.zen-exit-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		width: 32px;
		height: 32px;
		border: none;
		background: var(--color-bg-secondary, rgba(0, 0, 0, 0.05));
		color: var(--color-text-secondary, #6b7280);
		border-radius: var(--radius-md, 6px);
		cursor: pointer;
		transition:
			background 0.15s,
			color 0.15s;
	}

	.zen-exit-btn:hover {
		background: var(--color-bg-overlay, rgba(0, 0, 0, 0.1));
		color: var(--color-text, #1f2937);
	}

	/* ── Mobile responsive ──
	   Same single-scroll model as desktop (via .main-content). The editor
	   sticky offset is driven dynamically from the bar height (L-4), so no
	   mobile override is needed here — only padding adjustments. */
	@media (max-width: 767px) {
		.doc-header__inner {
			padding: 16px 16px 8px;
		}

		.doc-title-input {
			font-size: 1.75rem;
		}
	}
</style>
