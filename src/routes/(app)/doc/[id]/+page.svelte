<script lang="ts">
	import { browser } from '$app/environment';
	import { invalidate, goto } from '$app/navigation';
	import { onMount, onDestroy } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from '$lib/stores/toast.svelte';
	import { showGamificationToasts } from '$lib/utils/api';
	import Editor from '$lib/components/editor/Editor.svelte';
	import TableOfContents from '$lib/components/editor/TableOfContents.svelte';
	import RevisionList from '$lib/components/editor/RevisionList.svelte';
	import DocumentRevisionDiff from '$lib/components/editor/DocumentRevisionDiff.svelte';
	import DocSidePanel from '$lib/components/ui/DocSidePanel.svelte';
	import TagPicker from '$lib/components/ui/TagPicker.svelte';
	import EmojiPicker from '$lib/components/ui/EmojiPicker.svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import PresenceAvatars from '$lib/components/editor/PresenceAvatars.svelte';
	import ConnectionStatus from '$lib/components/ui/ConnectionStatus.svelte';
	import AiPanel from '$lib/components/editor/AiPanel.svelte';
	import CommentPanel from '$lib/components/editor/CommentPanel.svelte';
	import NestedDocuments from '$lib/components/doc/NestedDocuments.svelte';
	import type { Editor as TipTapEditor } from '@tiptap/core';
	import type { CollaborationConnection } from '$lib/components/editor/collaboration-provider';
	import type { PageData } from './$types';
	import { DEFAULT_READING_WPM, estimateReadingMinutes } from '$lib/utils/reading-time';
	import { zen } from '$lib/stores/zen.svelte';
	import { canClient } from '$lib/utils/can';
	import * as m from '$lib/paraglide/messages.js';

	onDestroy(() => zen.exit());

	onMount(() => {
		// Apply the persisted per-document view-mode preference once we are in
		// the browser. Done here (not in the $state initializer) to keep SSR
		// markup deterministic — the server can't see localStorage.
		viewMode = resolveViewMode(data.document.id, data.document.publishedAt);

		// Save via sendBeacon when page is hidden or unloaded — the debounced
		// fetch may never fire if the user closes the tab quickly.
		function handlePageHide() {
			sendBeaconSave();
		}
		function handleVisibilityChange() {
			if (document.visibilityState === 'hidden') {
				sendBeaconSave();
			}
		}
		window.addEventListener('pagehide', handlePageHide);
		document.addEventListener('visibilitychange', handleVisibilityChange);
		return () => {
			window.removeEventListener('pagehide', handlePageHide);
			document.removeEventListener('visibilitychange', handleVisibilityChange);
		};
	});

	type PanelView = 'toc' | 'revisions' | 'backlinks' | 'comments';
	const PANEL_TABS: PanelView[] = ['toc', 'revisions', 'backlinks', 'comments'];

	let { data }: { data: PageData } = $props();

	let editorInstance = $state<TipTapEditor | null>(null);
	let collabConnection = $state<CollaborationConnection | null>(null);
	let panelView = $state<PanelView | null>(null);

	function handleTabKeydown(e: KeyboardEvent) {
		if (!panelView) return;
		const idx = PANEL_TABS.indexOf(panelView);
		let next = idx;
		if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
			e.preventDefault();
			next = (idx + 1) % PANEL_TABS.length;
		} else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
			e.preventDefault();
			next = (idx - 1 + PANEL_TABS.length) % PANEL_TABS.length;
		} else if (e.key === 'Home') {
			e.preventDefault();
			next = 0;
		} else if (e.key === 'End') {
			e.preventDefault();
			next = PANEL_TABS.length - 1;
		} else {
			return;
		}
		const tab = PANEL_TABS[next];
		if (!tab) return;
		openPanel(tab);
		const btn = document.getElementById(`panel-tab-${tab}`);
		btn?.focus();
	}
	let pendingComment = $state<{ commentId: string; anchorText: string } | null>(null);

	let revisionHistoryUi = $state({
		highlightChanges: false,
		selectedRevisionId: null as string | null,
		headRevisionId: null as string | null,
	});
	type RevisionInlinePart = { kind: 'equal' | 'add' | 'remove'; text: string };
	let revisionInlineParts = $state<RevisionInlinePart[]>([]);
	let revisionMarkdownPair = $state<{ from: string; to: string } | null>(null);
	let revisionDiffLoading = $state(false);
	let revisionDiffError = $state<string | null>(null);
	let revisionDiffFromTo = $state<{
		from: number;
		to: number;
		fromMeta?: { authorName: string | null; createdAt: string };
		toMeta?: { authorName: string | null; createdAt: string };
	} | null>(null);
	let revisionDiffRetryKey = $state(0);

	const showRevisionDiffLayer = $derived(
		revisionHistoryUi.highlightChanges &&
			revisionHistoryUi.selectedRevisionId !== null &&
			revisionHistoryUi.headRevisionId !== null &&
			revisionHistoryUi.selectedRevisionId !== revisionHistoryUi.headRevisionId
	);

	let wasDiffLayer = false;
	$effect(() => {
		if (showRevisionDiffLayer) {
			editorInstance = null;
			wasDiffLayer = true;
		} else if (wasDiffLayer) {
			wasDiffLayer = false;
			editorMountKey++;
		}
	});

	function openPanel(view: PanelView) {
		panelView = view;
		// On desktop both panels share the right side — close AI panel to avoid overlap
		if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
			aiPanelOpen = false;
		}
	}

	function closePanel() {
		panelView = null;
	}

	function toggleAiPanel() {
		aiPanelOpen = !aiPanelOpen;
		// On desktop: close DocSidePanel to avoid overlap on the right side
		if (aiPanelOpen && typeof window !== 'undefined' && window.innerWidth >= 1024) {
			panelView = null;
		}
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
	let pendingContent = $state<{ content: object; text: string } | null>(null);
	// Monotonically increasing counter — incremented on every editor update.
	// Used to check "is the save response still for the latest version?" without
	// comparing $state proxies to their raw values (proxy === raw → warning).
	let saveSeq = 0;
	let starredOverride = $state<boolean | null>(null);
	let starLoading = $state(false);
	let actionsOpen = $state(false);
	let panelsMenuOpen = $state(false);

	/** Schließt alle Meta-Bar-Dropdowns. Wird vom Outside-Click-Overlay und
	 *  Escape-Handler genutzt, damit jeweils nur EIN Menü offen sein kann. */
	function closeAllMenus() {
		actionsOpen = false;
		panelsMenuOpen = false;
	}
	let publishedAt = $state<Date | string | null>(data.document.publishedAt);
	let moveCollectionId = $state<string>(data.document.collectionId ?? '');
	let fullWidthOverride = $state<boolean | null>(null);
	/*
	 * View mode (true = read, false = edit). Persisted per-document in
	 * localStorage so a user's choice survives doc navigation, refresh, and
	 * cross-session use. The default — when no preference is stored — falls
	 * back to publish-state (published = read by default, draft = edit).
	 *
	 * Initial value uses the publish-state default to keep SSR markup in sync
	 * with the server. The actual stored preference is loaded in onMount and
	 * inside the reset-effect, which only run in the browser. Worst case is a
	 * single-frame flicker of the toolbar on hydration when the stored choice
	 * differs from the default.
	 */
	const VIEW_MODE_STORAGE_PREFIX = 'orimora:doc-viewmode:';

	function loadViewModePref(docId: string): boolean | null {
		if (!browser) return null;
		const stored = localStorage.getItem(VIEW_MODE_STORAGE_PREFIX + docId);
		if (stored === 'read') return true;
		if (stored === 'edit') return false;
		return null;
	}

	function saveViewModePref(docId: string, mode: boolean): void {
		if (!browser) return;
		try {
			localStorage.setItem(VIEW_MODE_STORAGE_PREFIX + docId, mode ? 'read' : 'edit');
		} catch {
			// Storage may be disabled (private mode, quota). Silently degrade —
			// the UI still toggles, just doesn't persist across navigation.
		}
	}

	function resolveViewMode(docId: string, published: Date | string | null): boolean {
		const stored = loadViewModePref(docId);
		return stored !== null ? stored : !!published;
	}

	let viewMode = $state<boolean>(!!data.document.publishedAt);
	let aiPanelOpen = $state(false);
	/*
	 * Publish-state confirmation. `null` means no dialog is shown; otherwise
	 * the boolean is the *target* state the user is confirming (true = move
	 * to published, false = move back to draft). Both directions confirm —
	 * unpublishing is destructive (loss of visibility, broken share links in
	 * the worst case) and publishing is too (suddenly team-wide visible).
	 */
	let publishConfirm = $state<{ target: boolean } | null>(null);
	let publishSubmitting = $state(false);
	let showRequiredReadingModal = $state(false);
	let reqReadScope = $state<'team' | 'group'>('team');
	let reqReadGroupIds = $state<string[]>([]);
	let reqReadDeadline = $state('');
	let reqReadNote = $state('');
	let reqReadSubmitting = $state(false);
	let reqBannerCompleted = $state(false);
	let reqBannerSubmitting = $state(false);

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
	const showReqBanner = $derived(
		data.requiredDocStatus?.isRequired &&
			!data.requiredDocStatus?.completed &&
			!reqBannerCompleted
	);

	// Admin-facing indicator: this document IS required reading (and for whom).
	// Shown to users with `settings.required_reading` independent of their own
	// scope — so marking a doc required (even for a role/group you are not in)
	// gives visible confirmation, not silence.
	const reqAssignmentScopeLabel = $derived.by(() => {
		const a = data.requiredDocAssignment;
		if (!a) return null;
		if (a.scope === 'group' && a.groups.length > 0)
			return m.req_read_scope_group({ name: a.groups.map((g) => g.name).join(', ') });
		return m.req_read_scope_team();
	});

	async function handleRequiredReadingComplete() {
		if (!data.requiredDocStatus?.requiredDocumentId) return;
		reqBannerSubmitting = true;
		try {
			const res = await fetch('/api/requiredDocuments.complete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					requiredDocumentId: data.requiredDocStatus.requiredDocumentId,
				}),
			});
			const json = await res.json();
			if (json.ok) {
				reqBannerCompleted = true;
				toast.success(m.req_read_banner_done());
				showGamificationToasts(json);
			}
		} finally {
			reqBannerSubmitting = false;
		}
	}

	async function handleAssignRequiredReading() {
		reqReadSubmitting = true;
		try {
			const res = await fetch('/api/requiredDocuments.create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				// `<input type="datetime-local">` yields a naive local-time string
				// like "2026-05-30T14:30" (no seconds, no offset). The server's
				// Zod schema uses `z.string().datetime()` which strictly requires
				// an ISO 8601 UTC value with `Z` or an offset — otherwise 400
				// "Invalid ISO Datetime". Convert via Date so the user's local
				// timezone is correctly resolved to UTC before sending.
				body: JSON.stringify({
					documentId: data.document.id,
					scope: reqReadScope,
					groupIds: reqReadScope === 'group' ? reqReadGroupIds : [],
					dueDate: reqReadDeadline ? new Date(reqReadDeadline).toISOString() : null,
					note: reqReadNote || null,
				}),
			});
			const json = await res.json();
			if (json.ok) {
				toast.success(m.req_read_assign_success());
				showRequiredReadingModal = false;
				// Refresh the loader so `requiredDocStatus` reflects the new
				// assignment immediately — otherwise the page keeps the stale
				// "not required" status from initial load: the acknowledge banner
				// never appears and a confused re-submit hits the unique constraint
				// (409 "already marked as required reading").
				reqBannerCompleted = false;
				await invalidate('app:document');
			} else {
				toast.error(json.error ?? m.req_read_assign_error());
			}
		} catch {
			toast.error(m.req_read_assign_error());
		} finally {
			reqReadSubmitting = false;
		}
	}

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
			viewMode = resolveViewMode(data.document.id, data.document.publishedAt);
			zen.exit();
			pendingContent = null;
			actionsOpen = false;
			reqBannerCompleted = false;
			panelView = null;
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
			revisionHistoryUi = {
				highlightChanges: false,
				selectedRevisionId: null,
				headRevisionId: null,
			};
			revisionInlineParts = [];
			revisionMarkdownPair = null;
			revisionDiffLoading = false;
			revisionDiffError = null;
			revisionDiffFromTo = null;
			revisionDiffRetryKey = 0;
		}
	});

	// The diff layer is independent of the side panel — closing the panel does not
	// clear the diff. The diff is exited via its own close button in the banner.

	$effect(() => {
		if (!browser) return;
		void revisionDiffRetryKey;
		const docId = data.document.id;
		const { highlightChanges, selectedRevisionId, headRevisionId } = revisionHistoryUi;

		const shouldFetch =
			highlightChanges &&
			selectedRevisionId &&
			headRevisionId &&
			selectedRevisionId !== headRevisionId;

		if (!shouldFetch) {
			revisionInlineParts = [];
			revisionMarkdownPair = null;
			revisionDiffLoading = false;
			revisionDiffError = null;
			revisionDiffFromTo = null;
			return;
		}

		let cancelled = false;
		revisionDiffLoading = true;
		revisionDiffError = null;

		(async () => {
			try {
				const params = new URLSearchParams({
					documentId: docId,
					fromId: selectedRevisionId,
					toId: headRevisionId,
					view: 'inline',
				});
				const res = await fetch(`/api/documents.revisionDiff?${params}`);
				const json = (await res.json()) as {
					ok: boolean;
					error?: string;
					data?: {
						parts: RevisionInlinePart[];
						from: { revision: number; authorName: string | null; createdAt: string };
						to: { revision: number; authorName: string | null; createdAt: string };
						fromMarkdown?: string;
						toMarkdown?: string;
					};
				};
				if (cancelled) return;
				if (!res.ok || !json.ok) {
					throw new Error(json.error ?? `HTTP ${res.status}`);
				}
				const parts = json.data?.parts;
				if (!Array.isArray(parts)) {
					throw new Error('Invalid diff response');
				}
				revisionInlineParts = parts;
				revisionDiffFromTo =
					json.data?.from && json.data?.to
						? {
								from: json.data.from.revision,
								to: json.data.to.revision,
								fromMeta: {
									authorName: json.data.from.authorName,
									createdAt: json.data.from.createdAt,
								},
								toMeta: {
									authorName: json.data.to.authorName,
									createdAt: json.data.to.createdAt,
								},
							}
						: null;
				revisionMarkdownPair =
					json.data?.from && json.data?.to
						? {
								from: json.data.fromMarkdown ?? '',
								to: json.data.toMarkdown ?? '',
							}
						: null;
			} catch (e) {
				if (!cancelled) {
					revisionDiffError = e instanceof Error ? e.message : m.doc_diff_loading();
					revisionInlineParts = [];
					revisionMarkdownPair = null;
					revisionDiffFromTo = null;
				}
			} finally {
				if (!cancelled) revisionDiffLoading = false;
			}
		})();

		return () => {
			cancelled = true;
		};
	});

	function debounce<T extends (...args: never[]) => unknown>(fn: T, ms: number): T {
		let timer: ReturnType<typeof setTimeout>;
		return ((...args: Parameters<T>) => {
			clearTimeout(timer);
			timer = setTimeout(() => fn(...args), ms);
		}) as T;
	}

	async function doSaveTitle(t: string): Promise<void> {
		try {
			const res = await fetch('/api/documents.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: data.document.id, title: t }),
			});
			if (res.ok) {
				const json = await res.json();
				showGamificationToasts(json, { quiet: true });
			}
			await invalidate('app:collections');
		} catch (err) {
			if (!(err instanceof Error)) throw err;
		}
	}

	async function doSaveContent(content: object, text: string, seq: number): Promise<void> {
		try {
			const res = await fetch('/api/documents.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: data.document.id, content, text }),
			});
			if (res.ok) {
				const json = await res.json();
				showGamificationToasts(json, { quiet: true });
				if (saveSeq === seq) {
					pendingContent = null;
				}
			}
		} catch (err) {
			if (!(err instanceof Error)) throw err;
		}
	}

	/** Fire-and-forget save via sendBeacon for pagehide/beforeunload. */
	function sendBeaconSave() {
		if (!pendingContent || !browser) return;
		const payload = JSON.stringify({
			id: data.document.id,
			content: pendingContent.content,
			text: pendingContent.text,
		});
		navigator.sendBeacon(
			'/api/documents.update',
			new Blob([payload], { type: 'application/json' })
		);
	}

	const saveTitle = debounce(doSaveTitle, 500);
	const saveContent = debounce(
		(content: object, text: string, seq: number) => doSaveContent(content, text, seq),
		1000
	);

	function handleTitleInput(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		title = input.value;
		saveTitle(input.value);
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
		const seq = ++saveSeq;
		pendingContent = { content, text };
		saveContent(content, text, seq);
	}

	function handleForceSave() {
		doSaveTitle(title);
		if (pendingContent) {
			const seq = ++saveSeq;
			doSaveContent(pendingContent.content, pendingContent.text, seq);
		}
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
		if (next === viewMode) return;
		viewMode = next;
		saveViewModePref(data.document.id, viewMode);
		if (!viewMode && editorInstance) {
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
			const res = await fetch(endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ documentId: data.document.id }),
			});
			if (res.ok) {
				const json = await res.json();
				showGamificationToasts(json);
				starredOverride = !starred;
				await invalidate('app:collections');
			}
		} catch {
			// best-effort
		} finally {
			starLoading = false;
		}
	}

	async function apiPost(endpoint: string, body: Record<string, unknown>) {
		const res = await fetch(endpoint, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		});
		if (!res.ok) {
			const err = (await res.json().catch(() => ({}))) as { error?: string };
			throw new Error(err.error ?? `HTTP ${res.status}`);
		}
		const json = (await res.json()) as {
			ok: boolean;
			data: Record<string, unknown>;
			meta?: {
				badgesEarned?: Array<{
					id: string;
					name: string;
					emoji: string;
					bonusPoints: number;
				}>;
			};
		};
		showGamificationToasts(json);
		return json;
	}

	function requestPublishChange(target: boolean): void {
		const isPublished = !!publishedAt;
		if (target === isPublished) return;
		actionsOpen = false;
		publishConfirm = { target };
	}

	async function confirmPublishChange(): Promise<void> {
		if (!publishConfirm || publishSubmitting) return;
		publishSubmitting = true;
		try {
			const result = await apiPost('/api/documents.publish', { id: data.document.id });
			publishedAt = (result.data.publishedAt as string | null) ?? null;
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
		actionsOpen = false;
		try {
			await apiPost('/api/documents.archive', { id: data.document.id });
			toast.success(m.doc_toast_archived());
			await invalidate('app:collections');
			await goto('/home');
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_toast_archive_failed());
		}
	}

	async function handleDuplicate(): Promise<void> {
		actionsOpen = false;
		try {
			const result = await apiPost('/api/documents.duplicate', { id: data.document.id });
			await invalidate('app:collections');
			toast.success(m.doc_toast_duplicated());
			await goto(`/doc/${result.data.id}`);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.doc_toast_duplicate_failed());
		}
	}

	async function handleMove(): Promise<void> {
		showMoveModal = false;
		try {
			await apiPost('/api/documents.move', {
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
		if (e.key === 'Escape') {
			closeAllMenus();
		}
		// 'e' key outside of text inputs/editor → toggle edit mode
		if (e.key === 'e' && !e.metaKey && !e.ctrlKey && !e.altKey) {
			const tag = (e.target as HTMLElement).tagName?.toLowerCase();
			if (
				tag !== 'input' &&
				tag !== 'textarea' &&
				!(e.target as HTMLElement).isContentEditable
			) {
				e.preventDefault();
				toggleViewMode();
			}
		}
	}

	function formatUpdatedAt(date: Date | string): string {
		const d = typeof date === 'string' ? new Date(date) : date;
		const now = new Date();
		const diffMs = now.getTime() - d.getTime();
		const diffMin = Math.floor(diffMs / 60_000);
		const diffHours = Math.floor(diffMs / 3_600_000);

		if (diffMin < 1) return m.doc_updated_just_now();
		if (diffMin < 60) return m.doc_updated_min_ago({ count: String(diffMin) });
		if (diffHours < 24) return m.doc_updated_hours_ago({ count: String(diffHours) });
		return m.doc_updated_date({ date: d.toLocaleDateString() });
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

<div
	class="doc-page"
	class:full-width={isFullWidth}
	class:zen-active={zen.active}
	class:ai-panel-desktop-open={aiPanelOpen}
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
					<line x1="18" y1="6" x2="6" y2="18" />
					<line x1="6" y1="6" x2="18" y2="18" />
				</svg>
			</button>
		</div>
	{/if}

	<!-- Sticky breadcrumb bar. Sits at the top of .doc-page (outside the
	     scroll container), so it always stays visible while the rest of
	     the document scrolls. The conditional matches the header below
	     it: if there's nothing to show (no breadcrumbs, no reading time,
	     no collab-id), the bar is omitted entirely so the editor toolbar
	     can take the visual top spot. -->
	{#if data.breadcrumb.length > 0 || readingTimeLabel || data.document.collaborativeId}
		<div class="doc-sticky-bar" class:zen-hidden={zen.active}>
			{#if data.breadcrumb.length > 0}
				<nav class="breadcrumb" aria-label={m.doc_breadcrumb_label()}>
					{#each data.breadcrumb as crumb, i (crumb.id)}
						{#if i > 0}
							<span class="breadcrumb-sep" aria-hidden="true">/</span>
						{/if}
						{#if crumb.type === 'collection'}
							<a href="/home" class="breadcrumb-item breadcrumb-collection"
								>{crumb.title}</a
							>
						{:else}
							<a href="/doc/{crumb.id}" class="breadcrumb-item">{crumb.title}</a>
						{/if}
					{/each}
					<span class="breadcrumb-sep" aria-hidden="true">/</span>
					<span class="breadcrumb-current" aria-current="page"
						>{title || m.doc_untitled()}</span
					>
				</nav>
			{:else}
				<span class="doc-sticky-bar__spacer" aria-hidden="true"></span>
			{/if}
			<PresenceAvatars provider={collabConnection?.provider ?? null} />
			{#if data.document.collaborativeId}
				<span class="doc-collab-id" title={m.doc_ref_id_title()}
					>{data.document.collaborativeId}</span
				>
			{/if}
			{#if readingTimeLabel}
				<span
					class="doc-reading-time"
					title={m.doc_reading_time_title({ wpm: String(DEFAULT_READING_WPM) })}
					>{readingTimeLabel}</span
				>
			{/if}
		</div>
	{/if}

	<!-- Page body. No internal scroll container — the surrounding
	     .main-content (in (app)/+layout.svelte) is the sole scroll
	     parent, so we don't double-stack overflow:auto containers (iOS
	     Safari rubber-bands awkwardly with nested scrolls). The sticky
	     breadcrumb bar above is `position: sticky; top: 0` relative to
	     .main-content; the editor toolbar inside Editor.svelte sticks
	     to `top: var(--editor-sticky-top)` so it parks directly under
	     the breadcrumb bar instead of overlapping it. -->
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
			{formatUpdatedAt(data.document.updatedAt)}
			{#if data.document.lastModifiedByName}
				<span class="updated-by"
					>{m.doc_updated_by({ name: data.document.lastModifiedByName })}</span
				>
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
				{#if data.backlinks.length > 0}
					<span class="backlink-count">{data.backlinks.length}</span>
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
							<path
								d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
							/>
						</svg>
						<span class="menu-item__label">{m.doc_panel_backlinks()}</span>
						{#if data.backlinks.length > 0}
							<span class="menu-item__badge">{data.backlinks.length}</span>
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
							<path
								d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
							/>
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
				<svg
					width="13"
					height="13"
					viewBox="0 0 24 24"
					fill="currentColor"
					aria-hidden="true"
				>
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
					<button class="menu-item" role="menuitem" onclick={handleDuplicate}>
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
							showMoveModal = true;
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
								showRequiredReadingModal = true;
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
						href="/api/documents.export?id={data.document.id}&format=markdown"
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
						href="/api/documents.export?id={data.document.id}&format=zip"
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
						href="/api/documents.export?id={data.document.id}&format=json"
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
					<button class="menu-item" role="menuitem" onclick={handleArchive}>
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
							showDeleteConfirm = true;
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

	<div class="doc-header">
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
								title={m.doc_icon_change()}>{emoji}</button
							>
						{/snippet}
					</EmojiPicker>
				{:else}
					<span class="doc-title-emoji doc-title-emoji--static" aria-hidden="true"
						>{emoji}</span
					>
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
								<circle cx="12" cy="12" r="10" />
								<path d="M8 14s1.5 2 4 2 4-2 4-2" />
								<line x1="9" y1="9" x2="9.01" y2="9" />
								<line x1="15" y1="9" x2="15.01" y2="9" />
							</svg>
						</button>
					{/snippet}
				</EmojiPicker>
			{/if}

			{#if viewMode}
				<h1 class="doc-title-view">{title || m.doc_untitled()}</h1>
			{:else}
				<input
					class="doc-title-input"
					type="text"
					value={title}
					oninput={handleTitleInput}
					placeholder={m.doc_untitled()}
					aria-label={m.doc_title_label()}
				/>
			{/if}
		</div>
		<TagPicker documentId={data.document.id} initialTags={data.documentTags} />
	</div>

	{#if showReqBanner}
		<div class="req-banner" role="alert">
			<svg
				width="16"
				height="16"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				aria-hidden="true"
				><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" /><path
					d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"
				/></svg
			>
			<span class="req-banner-text">{m.req_read_banner_text()}</span>
			{#if data.requiredDocStatus?.dueDate}
				{@const due = new Date(data.requiredDocStatus.dueDate)}
				{@const isOverdue = due.getTime() < Date.now()}
				<span class="req-banner-due" class:req-banner-due--overdue={isOverdue}>
					{isOverdue ? m.req_read_overdue() : due.toLocaleDateString()}
				</span>
			{/if}
			<button
				class="req-banner-btn"
				disabled={reqBannerSubmitting}
				onclick={handleRequiredReadingComplete}>{m.req_read_banner_button()}</button
			>
		</div>
	{/if}

	{#if isAdmin && data.requiredDocAssignment && !showReqBanner}
		<div class="req-admin-badge">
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
			<span>{m.req_read_doc_badge_for({ scope: reqAssignmentScopeLabel ?? '' })}</span>
			{#if data.requiredDocAssignment.dueDate}
				{@const due = new Date(data.requiredDocAssignment.dueDate)}
				<span class="req-admin-badge-due">{due.toLocaleDateString()}</span>
			{/if}
		</div>
	{/if}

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
			{#if showRevisionDiffLayer}
				<div class="doc-revision-diff-layer" role="region" aria-label={m.doc_diff_region()}>
					{#if revisionDiffLoading}
						<div class="doc-revision-diff-layer__state">
							<div
								class="doc-revision-diff-spinner"
								aria-label={m.doc_diff_loading_label()}
							></div>
							<span>{m.doc_diff_loading()}</span>
						</div>
					{:else if revisionDiffError}
						<div
							class="doc-revision-diff-layer__state doc-revision-diff-layer__state--error"
						>
							<p>{revisionDiffError}</p>
							<button
								type="button"
								class="doc-revision-diff-retry"
								onclick={() => revisionDiffRetryKey++}
							>
								{m.doc_diff_retry()}
							</button>
						</div>
					{:else if revisionDiffFromTo && revisionMarkdownPair}
						<div class="doc-revision-diff-fill">
							<DocumentRevisionDiff
								parts={revisionInlineParts}
								fromRevision={revisionDiffFromTo.from}
								toRevision={revisionDiffFromTo.to}
								fromMarkdown={revisionMarkdownPair.from}
								toMarkdown={revisionMarkdownPair.to}
								fromAuthor={revisionDiffFromTo.fromMeta?.authorName ?? null}
								fromDate={revisionDiffFromTo.fromMeta?.createdAt ?? null}
								toAuthor={revisionDiffFromTo.toMeta?.authorName ?? null}
								toDate={revisionDiffFromTo.toMeta?.createdAt ?? null}
								onrestore={() => {
									revisionHistoryUi.highlightChanges = false;
									revisionHistoryUi.selectedRevisionId = null;
									revisionInlineParts = [];
									revisionMarkdownPair = null;
									revisionDiffFromTo = null;
									revisionDiffError = null;
								}}
							/>
						</div>
					{/if}
				</div>
			{:else}
				<ConnectionStatus provider={collabConnection?.provider ?? null} />
				{#key `${data.document.id}-${editorMountKey}`}
					<Editor
						content={data.document.content as object | null}
						editable={!viewMode}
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

<DocSidePanel open={panelView !== null} onclose={closePanel}>
	{#snippet tabs()}
		<button
			id="panel-tab-toc"
			class="panel-tab"
			class:panel-tab--active={panelView === 'toc'}
			onclick={() => (panelView = 'toc')}
			onkeydown={handleTabKeydown}
			type="button"
			role="tab"
			aria-selected={panelView === 'toc'}
			aria-controls="panel-tabpanel-toc"
			tabindex={panelView === 'toc' ? 0 : -1}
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
				<line x1="3" y1="6" x2="21" y2="6" />
				<line x1="8" y1="12" x2="21" y2="12" />
				<line x1="8" y1="18" x2="21" y2="18" />
			</svg>
			{m.doc_panel_contents()}
		</button>
		<button
			id="panel-tab-revisions"
			class="panel-tab"
			class:panel-tab--active={panelView === 'revisions'}
			onclick={() => (panelView = 'revisions')}
			onkeydown={handleTabKeydown}
			type="button"
			role="tab"
			aria-selected={panelView === 'revisions'}
			aria-controls="panel-tabpanel-revisions"
			tabindex={panelView === 'revisions' ? 0 : -1}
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
				<circle cx="12" cy="12" r="10" />
				<polyline points="12 6 12 12 16 14" />
			</svg>
			{m.doc_panel_history()}
		</button>
		<button
			id="panel-tab-backlinks"
			class="panel-tab"
			class:panel-tab--active={panelView === 'backlinks'}
			onclick={() => (panelView = 'backlinks')}
			onkeydown={handleTabKeydown}
			type="button"
			role="tab"
			aria-selected={panelView === 'backlinks'}
			aria-controls="panel-tabpanel-backlinks"
			tabindex={panelView === 'backlinks' ? 0 : -1}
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
				<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
				<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
			</svg>
			{m.doc_panel_backlinks()}
			{#if data.backlinks.length > 0}
				<span class="panel-tab-badge">{data.backlinks.length}</span>
			{/if}
		</button>
		<button
			id="panel-tab-comments"
			class="panel-tab"
			class:panel-tab--active={panelView === 'comments'}
			onclick={() => (panelView = 'comments')}
			onkeydown={handleTabKeydown}
			type="button"
			role="tab"
			aria-selected={panelView === 'comments'}
			aria-controls="panel-tabpanel-comments"
			tabindex={panelView === 'comments' ? 0 : -1}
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
				<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
			</svg>
			{m.doc_panel_comments()}
		</button>
	{/snippet}
	{#snippet children()}
		{#if panelView === 'toc'}
			<div id="panel-tabpanel-toc" role="tabpanel" aria-labelledby="panel-tab-toc">
				<TableOfContents editor={editorInstance} />
			</div>
		{:else if panelView === 'revisions'}
			<div
				id="panel-tabpanel-revisions"
				role="tabpanel"
				aria-labelledby="panel-tab-revisions"
			>
				<RevisionList
					documentId={data.document.id}
					bind:historyUi={revisionHistoryUi}
					onrestore={async () => {
						revisionHistoryUi = {
							highlightChanges: false,
							selectedRevisionId: null,
							headRevisionId: null,
						};
						revisionInlineParts = [];
						revisionMarkdownPair = null;
						revisionDiffFromTo = null;
						revisionDiffError = null;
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
			<div id="panel-tabpanel-comments" role="tabpanel" aria-labelledby="panel-tab-comments">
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
	{/snippet}
</DocSidePanel>

<AiPanel editor={editorInstance} open={aiPanelOpen} onClose={() => (aiPanelOpen = false)} />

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
			<select id="move-collection" class="move-select" bind:value={moveCollectionId}>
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
	open={showRequiredReadingModal}
	title={m.req_read_assign_title()}
	onclose={() => (showRequiredReadingModal = false)}
>
	{#snippet children()}
		<div class="req-read-form">
			<div class="form-field">
				<label for="rr-scope" class="form-label">{m.req_read_assign_scope()}</label>
				<select id="rr-scope" class="move-select" bind:value={reqReadScope}>
					<option value="team">{m.req_read_assign_scope_team()}</option>
					<option value="group">{m.req_read_assign_scope_group()}</option>
				</select>
			</div>
			{#if reqReadScope === 'group'}
				<div class="form-field">
					<span class="form-label">{m.req_read_assign_group()}</span>
					<div class="req-read-group-list">
						{#each data.groups ?? [] as g (g.id)}
							<label class="req-read-group-option">
								<input type="checkbox" bind:group={reqReadGroupIds} value={g.id} />
								<span>{g.name}</span>
							</label>
						{/each}
					</div>
				</div>
			{/if}
			<div class="form-field">
				<label for="rr-deadline" class="form-label">{m.req_read_assign_deadline()}</label>
				<input
					id="rr-deadline"
					type="datetime-local"
					class="form-input"
					bind:value={reqReadDeadline}
				/>
			</div>
			<div class="form-field">
				<label for="rr-note" class="form-label">{m.req_read_assign_note()}</label>
				<input
					id="rr-note"
					type="text"
					class="form-input"
					maxlength="500"
					placeholder={m.req_read_assign_note_placeholder()}
					bind:value={reqReadNote}
				/>
			</div>
		</div>
	{/snippet}
	{#snippet actions()}
		<button class="btn-cancel" onclick={() => (showRequiredReadingModal = false)}
			>{m.req_read_assign_cancel()}</button
		>
		<button
			class="btn-confirm"
			disabled={reqReadSubmitting ||
				(reqReadScope === 'group' && reqReadGroupIds.length === 0)}
			onclick={handleAssignRequiredReading}>{m.req_read_assign_save()}</button
		>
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
		 * Sticky-offset for the editor toolbar: breadcrumb bar (36px) +
		 * doc-meta bar (~40px) = 76px. Keeps the formatting toolbar
		 * visible directly below both sticky bars when scrolled.
		 * Mobile override below uses smaller values.
		 */
		--editor-sticky-top: 76px;
	}

	/* ── Metadata bar ──
	   Lives inside .doc-scroll → scrolls away with the rest of the
	   document. No bottom border needed because .doc-sticky-bar above
	   it already provides the visual separation; doubling them up would
	   look like a thick double rule when the page is at the top. */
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
		   accessible above the side panel (z-index: 350 would override at 3). */
		z-index: var(--z-dropdown, 100);
		background: var(--color-bg, #fff);
	}

	/* ── Segmented toggle (status + view mode) ──
	   Two-button switch with the active option visibly raised. Replaces the
	   old colored "Draft/Published" pills and the "View/Edit" toggle button
	   in the meta bar. Both directions are explicit, so there is no
	   ambiguity about *what* the next click will do.
	*/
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
		/* Inactive option is dimmed so the active one reads as "selected"
		   at a glance; previously both options shared the secondary-text
		   color which made the toggle look like two equal buttons. */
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

	/* Mobile: Labels ausblenden, nur Icons zeigen — spart vertikalen Platz
	   und reduziert Visual Noise in der Meta-Bar. Desktop zeigt Labels wie
	   gehabt. */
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

	.meta-btn--ai {
		color: var(--color-accent);
		border-color: color-mix(in srgb, var(--color-accent) 35%, transparent);
		background: color-mix(in srgb, var(--color-accent) 6%, transparent);

		&:hover:not(:disabled) {
			background: color-mix(in srgb, var(--color-accent) 12%, transparent);
			color: var(--color-accent);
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

	/* ── Actions & Panels dropdowns ── */
	.actions-wrapper,
	.panels-wrapper {
		position: relative;
	}

	.panels-menu {
		/* Etwas breiter als das Aktionen-Menü, damit "Rückverweise (12)" nicht
		   umbricht. */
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

	@media (prefers-reduced-motion: reduce) {
		.actions-menu {
			animation: none;
		}
	}

	/* ── Sticky breadcrumb bar ──
	   Sticks to the top of .main-content (the only scroll container).
	   Height (36px desktop, 32px mobile) is mirrored in .doc-page's
	   --editor-sticky-top custom property so the editor toolbar sticks
	   right beneath it instead of overlapping. */
	.doc-sticky-bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3, 12px);
		flex-shrink: 0;
		padding: 8px 48px;
		min-height: 36px;
		background: var(--color-bg);
		border-bottom: 1px solid var(--color-border, #e5e7eb);
		position: sticky;
		top: 0;
		z-index: 4;
	}

	.doc-sticky-bar__spacer {
		flex: 1;
		min-width: 0;
	}

	.breadcrumb {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 2px;
		flex: 1;
		min-width: 0;
		margin: 0;
		font-size: 12px;
		color: var(--color-text-tertiary, #9ca3af);
	}

	.doc-reading-time {
		flex-shrink: 0;
		font-size: 12px;
		line-height: 1.3;
		color: var(--color-text-tertiary, #9ca3af);
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}

	.doc-collab-id {
		flex-shrink: 0;
		font-size: 11px;
		font-weight: var(--font-weight-medium, 500);
		line-height: 1.3;
		color: var(--color-text-tertiary, #9ca3af);
		white-space: nowrap;
		font-family: var(--font-mono, monospace);
		padding: 1px 5px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-sm, 3px);
		user-select: all;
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
		padding: 24px 48px 8px;
		flex-shrink: 0;
		max-width: var(--content-max-width, 616px);
		margin-left: auto;
		margin-right: auto;
		box-sizing: border-box;
		width: 100%;
	}

	.doc-title-row {
		display: flex;
		align-items: center;
		gap: 8px;
		position: relative;
	}

	/* Inline icon sits flush with the body's left edge; the title flows after it.
	   When absent, no slot is reserved so the title stays flush with the body.
	   Negative left margin pulls the glyph toward the gutter so the title indent
	   stays modest while the button keeps a 44px touch target. */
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
	}

	button.doc-title-emoji {
		min-width: 44px;
		min-height: 44px;
		margin-left: -8px;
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

	.meta-btn__emoji {
		font-size: 15px;
		line-height: 1;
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
		transition: padding-right 0.25s cubic-bezier(0.4, 0, 0.2, 1);
	}

	@media (min-width: 1024px) {
		.doc-page.ai-panel-desktop-open .doc-content {
			padding-right: 360px;
		}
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

	.doc-revision-diff-layer {
		flex: 1;
		min-height: 0;
		background: var(--color-bg);
		/* overflow: clip instead of hidden so position: sticky in
		   DocumentRevisionDiff.revision-diff-banner works relative to
		   .main-content (overflow: hidden creates a scroll ancestor, clip does not). */
		overflow: clip;
		display: flex;
		flex-direction: column;
	}

	.doc-revision-diff-fill {
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		overflow: clip;
	}

	.doc-revision-diff-layer__state {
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

	.doc-revision-diff-layer__state--error {
		color: var(--color-danger);
	}

	.doc-revision-diff-layer__state--error p {
		margin: 0;
		max-width: 320px;
	}

	.doc-revision-diff-retry {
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

	.doc-revision-diff-retry:hover {
		background: var(--color-bg-secondary);
	}

	.doc-revision-diff-spinner {
		width: 28px;
		height: 28px;
		border: 2px solid var(--color-border);
		border-top-color: var(--color-accent);
		border-radius: 50%;
		animation: revision-diff-spin 0.7s linear infinite;
	}

	@keyframes revision-diff-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.doc-revision-diff-spinner {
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

	.doc-page.full-width .doc-header {
		max-width: none;
	}

	/* ── Panel tabs (rendered via snippet inside DocSidePanel, need :global) ── */
	:global(.panel-tab) {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		flex-shrink: 0;
		padding: 6px 12px;
		min-height: 36px;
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

	/* ── Backlinks count badge in toolbar ── */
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

	/* ── Modal action buttons ── */
	.btn-cancel,
	.btn-delete {
		padding: 8px 16px;
		border-radius: 6px;
		font-size: 14px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background 0.15s,
			opacity 0.15s;
		font-family: inherit;
	}

	.btn-cancel {
		border: 1px solid var(--border, #e5e7eb);
		background: transparent;
		color: var(--text-primary, #1a1a1a);
	}

	.btn-cancel:hover {
		background: var(--bg-hover, rgba(0, 0, 0, 0.05));
	}

	.btn-delete {
		border: none;
		background: var(--color-danger);
		color: #fff;
	}

	.btn-delete:hover {
		background: color-mix(in srgb, var(--color-danger) 85%, #000);
	}

	.btn-confirm {
		padding: 8px 16px;
		border: none;
		border-radius: 6px;
		background: var(--color-accent, #3b82f6);
		color: #fff;
		font-size: 14px;
		font-weight: 500;
		cursor: pointer;
		font-family: inherit;
		transition: background 0.15s;

		&:hover:not(:disabled) {
			background: var(--color-accent-dark, #2563eb);
		}

		&:disabled {
			opacity: 0.6;
			cursor: not-allowed;
		}
	}

	/* Destructive confirm action — used when the confirm dialog is rolling
	   back something the user already published (loss of visibility). */
	.btn-confirm--danger {
		background: var(--color-danger);

		&:hover:not(:disabled) {
			background: color-mix(in srgb, var(--color-danger) 85%, #000);
		}
	}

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

	.move-select {
		height: 36px;
		padding: 0 10px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-bg, #fff);
		color: var(--color-text, #1a1a1a);
		font-size: 14px;
		font-family: inherit;
		outline: none;
		cursor: pointer;

		&:focus {
			border-color: var(--color-accent);
		}
	}

	/* ── Required Reading form ── */
	.req-read-form {
		display: flex;
		flex-direction: column;
		gap: var(--space-4, 16px);
	}

	.req-read-group-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-1, 4px);
		max-height: 180px;
		overflow-y: auto;
		padding: var(--space-2, 8px);
		border: 1px solid
			var(--color-border, color-mix(in srgb, var(--color-text) 12%, transparent));
		border-radius: var(--radius-md, 8px);
	}

	.req-read-group-option {
		display: flex;
		align-items: center;
		gap: var(--space-2, 8px);
		font-size: var(--text-sm);
		cursor: pointer;
	}

	.form-field {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.form-label {
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-secondary, #6b7280);
	}

	.form-input {
		height: 36px;
		padding: 0 10px;
		border: 1px solid var(--color-border, #e5e7eb);
		border-radius: var(--radius-sm, 6px);
		background: var(--color-bg, #fff);
		color: var(--color-text, #1a1a1a);
		font-size: 14px;
		font-family: inherit;
		outline: none;

		&:focus {
			border-color: var(--color-accent);
		}
	}

	/* ── Required Reading banner ── */
	.req-banner {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		background: color-mix(in srgb, var(--color-accent) 8%, transparent);
		border: 1px solid color-mix(in srgb, var(--color-accent) 30%, transparent);
		border-radius: var(--radius-md);
		margin: 0 var(--space-4) var(--space-4);
		color: var(--color-accent);
	}

	.req-banner-text {
		font-size: var(--text-sm);
		font-weight: 500;
		flex: 1;
		min-width: 0;
	}

	/* Admin-facing "this doc is required reading for X" chip — informational,
	   lighter than the acknowledge banner. */
	.req-admin-badge {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-3);
		margin: 0 var(--space-4) var(--space-4);
		background: var(--color-surface-2, color-mix(in srgb, var(--color-text) 5%, transparent));
		border: 1px solid color-mix(in srgb, var(--color-text) 12%, transparent);
		border-radius: var(--radius-full, 999px);
		color: var(--color-text-secondary, var(--color-text));
		font-size: var(--text-xs);
		font-weight: 500;
	}

	.req-admin-badge-due {
		color: var(--color-text-tertiary, var(--color-text-secondary));
		font-weight: 400;
	}

	.req-banner-due {
		font-size: 11px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--color-accent) 12%, transparent);
		white-space: nowrap;
	}

	.req-banner-due--overdue {
		background: color-mix(in srgb, var(--color-danger) 12%, transparent);
		color: var(--color-danger);
	}

	.req-banner-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 44px;
		padding: var(--space-2) var(--space-4);
		border: none;
		border-radius: var(--radius-md);
		background: var(--color-accent);
		color: #fff;
		font-size: var(--text-sm);
		font-weight: var(--font-weight-semibold);
		font-family: inherit;
		cursor: pointer;
		white-space: nowrap;
		transition: opacity var(--transition-fast);

		&:hover {
			opacity: 0.9;
		}
		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	@media (max-width: 767px) {
		.req-banner {
			margin: 0 var(--space-2) var(--space-2);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.delete-btn,
		.btn-cancel,
		.btn-delete {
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
	   Same single-scroll model as desktop (via .main-content). Only
	   adjustments here are paddings + the smaller editor sticky offset
	   that matches the smaller breadcrumb bar height (32px instead of
	   36px). */
	@media (max-width: 767px) {
		.doc-page {
			--editor-sticky-top: 68px; /* 32px breadcrumb + 36px meta */
		}

		.doc-sticky-bar {
			padding: 6px 12px;
			min-height: 32px;
		}

		.doc-header {
			padding: 16px 16px 8px;
		}

		.doc-title-input {
			font-size: 1.75rem;
		}

		.doc-meta {
			flex-wrap: wrap;
			gap: var(--space-1, 4px);
			padding: var(--space-2, 8px) var(--space-3, 12px);
			top: 32px; /* smaller breadcrumb on mobile */
			/* Wichtig: kein overflow, sonst clippt das absolute Dropdown-Menü
			   der Meta-Buttons. Labels sind auf Mobile eh weg → alle Icon-
			   Buttons passen nebeneinander. */
			overflow: visible;
		}

		/* Updated-At auf Mobile verstecken – Platz für die Buttons,
		   Info bleibt im Verlauf/Revisions-Panel verfügbar. */
		.updated-at,
		.updated-by {
			display: none;
		}

		/* Auf Mobile keinen Text in den Meta-Buttons anzeigen, nur die Icons.
		   Die aria-label sorgen für Screenreader-Zugang, title für Tooltip
		   (auf Touch egal, Icons bleiben eindeutig). */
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

		/* Backlink-Count-Badge bleibt sichtbar (klein, farblich abgesetzt). */
		.meta-btn :global(.backlink-count) {
			font-size: 10px;
			margin-left: 2px;
		}

		/* Segmented toggles auf Mobile: Status zeigt nur den Farbpunkt
		   (Label ausblenden), View-Toggle zeigt nur das Icon. So bleiben
		   beide Toggles tap-fähig (≥44px) ohne die Meta-Bar zu sprengen. */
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
</style>
