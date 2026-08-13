<script lang="ts">
	import { onMount } from 'svelte';
	import { Editor, findParentNode, type JSONContent } from '@tiptap/core';
	import { ensureKatexCss } from './katex-css';
	import * as m from '$lib/paraglide/messages.js';
	import BubbleMenu from '@tiptap/extension-bubble-menu';
	import { embedUrlDialog } from '$lib/stores/embed-url-dialog.svelte';
	import { linkUrlDialog } from '$lib/stores/link-url-dialog.svelte';
	import { buildEditorExtensions } from './extensions';
	import { insertEmbedIntoEditor } from './embed-insert';
	import { applyLinkDialogResult } from './link-edit';
	import FootnotePopover from './FootnotePopover.svelte';
	import type { FootnoteClickEvent } from './footnote-extension';
	import MathPopover from './MathPopover.svelte';
	import type { MathClickEvent } from './extensions';
	import {
		createCollaborationConnection,
		type CollaborationConnection,
	} from './collaboration-provider';
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { logger } from '$lib/logger';
	import EditorToolbar from './EditorToolbar.svelte';
	import EditorBubbleMenu from './EditorBubbleMenu.svelte';
	import EditorContextMenu from './EditorContextMenu.svelte';
	import EditorTableMenu from './EditorTableMenu.svelte';
	import EditorDialogs from './EditorDialogs.svelte';
	import { insertImageFromFile } from './image-upload';

	const TOOLBAR_STORAGE_KEY = 'editor-toolbar-visible';
	function readToolbarPref(): boolean {
		if (!browser) return false;
		return localStorage.getItem(TOOLBAR_STORAGE_KEY) === '1';
	}

	const TableBubbleMenu = BubbleMenu.extend({ name: 'tableBubbleMenuExtension' });
	const findTableParent = findParentNode((node) => node.type.name === 'table');

	interface Props {
		content?: object | null;
		editable?: boolean;
		/** When set, uploaded images are associated with this document */
		documentId?: string | null;
		/** TipTap Focus extension outline on the active block (user preference) */
		blockFocusHighlight?: boolean;
		/** When true, document uses full-width layout (no centering). */
		fullWidth?: boolean;
		/** WebSocket URL for Hocuspocus collaboration server. When set, enables real-time editing. */
		collabUrl?: string | null;
		/** Current user info for collaboration cursors. */
		collabUser?: { name: string; color: string } | null;
		/** Built-in time-based "Saving…/Saved" indicator. Disable when the parent
		 *  surfaces its own (real) save state to avoid conflicting signals. */
		showSaveIndicator?: boolean;
		onUpdate?: (content: object, text: string) => void;
		onTitleChange?: (title: string) => void;
		onAddComment?: (commentId: string, anchorText: string) => void;
		onCommentClick?: (commentId: string) => void;
		editor?: Editor | null;
		/** Exposed for parent to bind and pass to PresenceAvatars / ConnectionStatus. */
		collabConnection?: CollaborationConnection | null;
	}

	let {
		content = null,
		editable = true,
		documentId = null,
		blockFocusHighlight = true,
		fullWidth = false,
		collabUrl = null,
		collabUser = null,
		showSaveIndicator = true,
		onUpdate,
		onTitleChange,
		onAddComment,
		onCommentClick,
		editor = $bindable(null),
		collabConnection = $bindable(null),
	}: Props = $props();

	let editorEl: HTMLDivElement | undefined = $state();
	let bubbleMenuEl: HTMLDivElement | undefined = $state();
	let tableFloatingMenuEl: HTMLDivElement | undefined = $state();
	let toolbarVisible = $state(readToolbarPref());

	function toggleToolbar() {
		toolbarVisible = !toolbarVisible;
		if (browser) localStorage.setItem(TOOLBAR_STORAGE_KEY, toolbarVisible ? '1' : '0');
	}

	// Hidden file input for image uploads. Lives OUTSIDE the collapsible toolbar
	// because both the toolbar button AND the slash command `/image` trigger it
	// via document.querySelector('.editor-image-input'). If the input sat inside
	// the toolbar block, it would vanish from the DOM when the toolbar is
	// collapsed → clicks silently fail. (regression fix)
	async function handleImageFileInput(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		if (!editor || files.length === 0) return;
		for (const file of files) {
			await insertImageFromFile(editor, file, documentId);
		}
	}

	/** Footnote popover state */
	let footnotePopover = $state<{
		pos: number;
		content: string;
		id: string;
		x: number;
		y: number;
	} | null>(null);

	/** Math (KaTeX) edit popover state */
	let mathPopover = $state<{
		pos: number;
		type: 'inline' | 'block';
		latex: string;
		x: number;
		y: number;
	} | null>(null);

	let tick = $state(0);
	// True when the collab server refused the connection (no read access on the
	// document). Terminal for this mount: overrides `editable` — nothing typed
	// into a denied editor could ever be persisted.
	let collabDenied = $state(false);
	let docWords = $state(0);
	let docChars = $state(0);
	let saveStatus: 'idle' | 'saving' | 'saved' = $state('idle');
	let saveTimeout: ReturnType<typeof setTimeout> | null = null;
	let savedTimeout: ReturnType<typeof setTimeout> | null = null;

	async function openLinkDialog() {
		if (!editor) return;
		const previous = (editor.getAttributes('link').href as string | undefined) ?? '';
		const url = await linkUrlDialog.request(previous);
		applyLinkDialogResult(editor, url);
	}

	function openEmbedDialog() {
		if (!editor) return;
		void insertEmbedIntoEditor(editor);
	}

	function triggerSaveIndicator() {
		saveStatus = 'saving';
		if (saveTimeout) clearTimeout(saveTimeout);
		if (savedTimeout) clearTimeout(savedTimeout);
		saveTimeout = setTimeout(() => {
			saveStatus = 'saved';
			savedTimeout = setTimeout(() => {
				saveStatus = 'idle';
			}, 2000);
		}, 1000);
	}

	/** True when the document holds an inline/block math node (needs KaTeX CSS). */
	function docHasMath(ed: Editor): boolean {
		let found = false;
		ed.state.doc.descendants((node) => {
			if (found) return false;
			if (node.type.name === 'inlineMath' || node.type.name === 'blockMath') found = true;
			return !found;
		});
		return found;
	}

	onMount(() => {
		let allowTick = true;
		let destroyed = false;
		let contentLoaded = false;
		// F-07-008: KaTeX CSS is loaded lazily the first time math appears (initial
		// content, collab sync, paste, or a slash-command insert) — not eagerly on
		// every editor mount. The flag keeps the per-transaction check O(1) afterwards.
		let katexCssRequested = false;
		function requestKatexCssIfMath(ed: Editor) {
			if (katexCssRequested || !docHasMath(ed)) return;
			katexCssRequested = true;
			void ensureKatexCss();
		}

		const isCollab = !!(collabUrl && documentId && collabUser);
		let connection: CollaborationConnection | null = null;

		if (!isCollab) {
			contentLoaded = true;
		}

		editor = new Editor({
			element: editorEl!,
			extensions: [
				...buildEditorExtensions(documentId, {
					collaboration: isCollab,
					onCommentClick,
					onMathClick: (event: MathClickEvent) => {
						// Atom math nodes can't host a cursor, so a click opens the LaTeX
						// editor instead. Position the popover above the clicked node,
						// mirroring the footnote popover's anchoring.
						if (!editor || !editorEl || !editor.isEditable) return;
						const domPos = editor.view.coordsAtPos(event.pos);
						const editorRect = editorEl.getBoundingClientRect();
						mathPopover = {
							pos: event.pos,
							type: event.type,
							latex: event.latex,
							x: Math.max(0, domPos.left - editorRect.left),
							y: domPos.top - editorRect.top,
						};
					},
				}),
				BubbleMenu.configure({
					element: bubbleMenuEl!,
					shouldShow: ({ from, to }) => from !== to,
					/*
					 * `strategy: 'fixed'` keeps the menu's `position` consistent with
					 * the parked-off-screen default in EditorBubbleMenu's CSS. Without
					 * this, Tippy uses its `absolute` default — meaning the FIRST
					 * show() doesn't override our `position: fixed`, but every later
					 * updatePosition() sets `position: absolute` inline. Mixing the
					 * two can cause subtle layout shifts on a re-show after document
					 * switch, plus it changes the meaning of any stale inline
					 * top/left value left over from the previous lifecycle.
					 */
					options: { strategy: 'fixed' },
				}),
				TableBubbleMenu.configure({
					pluginKey: 'tableBubbleMenu',
					element: tableFloatingMenuEl!,
					/*
					 * IMPORTANT: do NOT set `appendTo: () => document.body` here.
					 *
					 * Tippy/Floating-UI in `appendTo` mode physically MOVES the
					 * bound element out of its Svelte parent and into <body>. When
					 * the editor remounts (e.g. via the +page.svelte
					 * `{#key id-editorMountKey}` block — fires after revision restore,
					 * navigation between docs, hot-module reload), Svelte cleanup
					 * cannot find the moved element to remove. The new editor mounts
					 * a *fresh* element and tippy moves THAT one to body too — leaving
					 * the previous one behind as an orphan in the top layer.
					 *
					 * User-visible symptom: the table bubble appears two (or more!)
					 * times stacked, and the duplicates are unclickable because their
					 * editor instance was destroyed.
					 *
					 * Without `appendTo`, the element stays inside the Svelte
					 * <EditorTableMenu>, gets unmounted with the wrapper, and tippy
					 * still positions it correctly via `position: fixed` from
					 * `options.strategy`.
					 */
					shouldShow: ({ editor: ed, state }) => {
						if (!ed.isEditable) return false;
						// Double-check with TipTap's own isActive — findTableParent can
						// return a stale result at selection boundary edge cases.
						if (!ed.isActive('table')) return false;
						return findTableParent(state.selection) !== undefined;
					},
					options: {
						strategy: 'fixed',
						placement: 'top',
						offset: 8,
						flip: true,
					},
				}),
			],
			content: content ?? undefined,
			editable,
			editorProps: {
				// Document @-mentions navigate to the linked document on click, in
				// both read and edit mode (mentions are non-editable atoms, so a
				// plain click can't place a cursor inside them). User mentions
				// (`user:<uuid>`) are intentionally not navigable.
				handleClickOn: (_view, _pos, node) => {
					if (node?.type.name !== 'mention') return false;
					const id = node.attrs.id;
					if (typeof id !== 'string' || !id.startsWith('doc:')) return false;
					void goto(`/doc/${id.slice(4)}`);
					return true;
				},
			},
			onTransaction: ({ editor: e }) => {
				// Catches math arriving via collab sync, paste, or a slash-command insert.
				requestKatexCssIfMath(e);
				queueMicrotask(() => {
					if (!allowTick) return;
					tick++;
				});
			},
			onUpdate: ({ editor: e }) => {
				if (!contentLoaded) return;

				const json = e.getJSON();
				const text = e.getText();

				if (onTitleChange) {
					const firstNode = json.content?.[0];
					if (firstNode?.type === 'heading') {
						const chunks = (firstNode.content ?? []) as JSONContent[];
						const title = chunks.map((n) => n.text ?? '').join('');
						onTitleChange(title);
					}
				}

				onUpdate?.(json, text);
				if (showSaveIndicator) triggerSaveIndicator();
			},
		});

		// F-07-008: a non-collab editor is created with its full content, so check
		// for math right away (onTransaction may not fire for constructor content).
		requestKatexCssIfMath(editor);

		// Wire up footnote click handler to show the popover
		const footnoteExt = editor.extensionManager.extensions.find((e) => e.name === 'footnote');
		if (footnoteExt) {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(footnoteExt.storage as any).onClickFootnote = (event: FootnoteClickEvent) => {
				const domPos = editor!.view.coordsAtPos(event.pos);
				const editorRect = editorEl!.getBoundingClientRect();
				footnotePopover = {
					pos: event.pos,
					content: event.content,
					id: event.id,
					x: Math.max(0, domPos.left - editorRect.left),
					y: domPos.top - editorRect.top,
				};
			};
		}

		const collabAbort = new AbortController();

		if (isCollab) {
			createCollaborationConnection({
				documentId: documentId!,
				collabUrl: collabUrl!,
				user: collabUser!,
				signal: collabAbort.signal,
			})
				.then((conn) => {
					if (destroyed) {
						// Signal was already aborted — we should not reach here normally,
						// but guard defensively in case the provider connected between the
						// signal check and this handler.
						conn.destroy();
						return;
					}
					connection = conn;
					collabConnection = conn;
					// OC-3 sync-guard: register the Yjs plugins only AFTER the first
					// successful sync. ySyncPlugin replaces the visible document with
					// the Y.Doc — before sync that Y.Doc is empty, which erased the
					// server-rendered content ("text flashes then disappears").
					conn.whenSynced
						.then(() => {
							if (destroyed) return;
							for (const plugin of conn.plugins) {
								editor?.registerPlugin(plugin);
							}
							contentLoaded = true;
						})
						.catch((err: unknown) => {
							if (destroyed) return;
							// Server refused the connection (no read access). The retry
							// loop is already stopped (OC-4). Keep the server-rendered
							// content visible and freeze editing — nothing typed here
							// could be saved. ConnectionStatus shows the denied banner.
							collabDenied = true;
							logger.warn('Collaboration access denied, editor set read-only', {
								err,
							});
						});
				})
				.catch((err: unknown) => {
					if (err instanceof DOMException && err.name === 'AbortError') {
						// Expected: editor was destroyed before WS could open — no log needed.
						return;
					}
					logger.error(
						'Failed to initialize collaboration, falling back to local editing',
						{
							err,
						}
					);
					contentLoaded = true;
				});
		}

		return () => {
			destroyed = true;
			// Abort any in-flight connection setup before the WebSocket is opened.
			collabAbort.abort();
			allowTick = false;
			if (saveTimeout) clearTimeout(saveTimeout);
			if (savedTimeout) clearTimeout(savedTimeout);
			connection?.destroy();
			collabConnection = null;
			editor?.destroy();
			editor = null;
		};
	});

	$effect(() => {
		if (!editor) return;
		editor.setEditable(editable && !collabDenied);
		/*
		 * `setEditable()` updates `view.props.editable` but ProseMirror only
		 * rewrites the `contenteditable` DOM attribute when the view next
		 * re-renders. Without a state transition that re-render does not
		 * happen synchronously — the toolbar disappears (because Svelte
		 * re-evaluates `{#if editable}`) but TipTap stays focusable and
		 * accepts keystrokes until the next user-initiated transaction.
		 *
		 * Dispatching the current transaction with `setMeta('addToHistory', false)`
		 * forces an immediate view update without polluting undo history,
		 * so `contenteditable=false` lands on the DOM in the same tick.
		 */
		editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
	});

	$effect(() => {
		if (!editor) {
			docWords = 0;
			docChars = 0;
			return;
		}
		void tick;
		const cc = editor.storage.characterCount;
		if (!cc) return;
		docWords = cc.words();
		docChars = cc.characters();
	});
</script>

<div class="editor-wrapper" class:editor-wrapper--no-block-focus={!blockFocusHighlight}>
	{#if editable && !collabDenied}
		<div
			class="toolbar-area"
			class:toolbar-area--centered={!fullWidth}
			class:toolbar-area--collapsed={!toolbarVisible}
		>
			<button
				class="toolbar-toggle"
				onclick={toggleToolbar}
				title={toolbarVisible ? m.editor_toolbar_hide() : m.editor_toolbar_show()}
				aria-label={m.editor_toolbar_toggle()}
				aria-expanded={toolbarVisible}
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
					{#if toolbarVisible}
						<polyline points="18 15 12 9 6 15" />
					{:else}
						<polyline points="6 9 12 15 18 9" />
					{/if}
				</svg>
			</button>
			{#if toolbarVisible}
				<div class="toolbar-slide toolbar-slide--open">
					<EditorToolbar
						{editor}
						{tick}
						centered={!fullWidth}
						onLinkClick={openLinkDialog}
						onEmbedClick={openEmbedDialog}
					/>
				</div>
			{/if}
		</div>

		<!--
			Hidden image file input. MUST stay outside the collapsible toolbar so
			that the toolbar button AND the slash command `/image` can trigger it
			regardless of whether the toolbar is currently shown.
		-->
		<input
			type="file"
			accept="image/jpeg,image/png,image/gif,image/webp,image/avif"
			multiple
			class="sr-only editor-image-input"
			aria-hidden="true"
			onchange={handleImageFileInput}
		/>
	{/if}

	<EditorDialogs />

	<div class="editor-main" style="position: relative">
		<EditorContextMenu {editor} {documentId}>
			{#snippet trigger({ props })}
				<div class="editor-content" {...props} bind:this={editorEl}></div>
			{/snippet}
		</EditorContextMenu>
		{#if footnotePopover}
			<FootnotePopover
				content={footnotePopover.content}
				x={footnotePopover.x}
				y={footnotePopover.y}
				onsave={(newContent) => {
					if (editor && footnotePopover) {
						editor.commands.updateFootnote(footnotePopover.pos, newContent);
					}
					footnotePopover = null;
				}}
				onclose={() => {
					footnotePopover = null;
				}}
			/>
		{/if}
		{#if mathPopover}
			<MathPopover
				latex={mathPopover.latex}
				type={mathPopover.type}
				x={mathPopover.x}
				y={mathPopover.y}
				onsave={(newLatex) => {
					if (editor && mathPopover) {
						if (mathPopover.type === 'block') {
							editor.commands.updateBlockMath({
								latex: newLatex,
								pos: mathPopover.pos,
							});
						} else {
							editor.commands.updateInlineMath({
								latex: newLatex,
								pos: mathPopover.pos,
							});
						}
					}
					mathPopover = null;
				}}
				onclose={() => {
					mathPopover = null;
				}}
			/>
		{/if}
	</div>

	<!-- Fixed to viewport bottom but inset from the left by app shell (sidebar), not over nav/gamification -->
	<div class="editor-status-bar" role="status" aria-live="polite">
		{#if editor}
			<span class="editor-status-bar__stats"
				>{m.editor_words_chars({
					words: docWords.toLocaleString(),
					chars: docChars.toLocaleString(),
				})}</span
			>
		{/if}
	</div>

	<EditorBubbleMenu
		bind:el={bubbleMenuEl}
		{editor}
		{tick}
		onLinkClick={openLinkDialog}
		{onAddComment}
	/>

	<EditorTableMenu bind:el={tableFloatingMenuEl} {editor} />

	{#if showSaveIndicator}
		<div
			class="save-indicator"
			class:visible={saveStatus !== 'idle'}
			aria-live="polite"
			aria-atomic="true"
		>
			{#if saveStatus === 'saving'}
				{m.editor_saving()}
			{:else if saveStatus === 'saved'}
				{m.editor_saved()}
			{/if}
		</div>
	{/if}
</div>

<style>
	.toolbar-area {
		position: sticky;
		/*
		 * Stick under the page-level sticky breadcrumb bar instead of at
		 * the very top. The doc page sets `--editor-sticky-top` on
		 * .doc-page (36px desktop, 32px mobile) — that custom property
		 * cascades down here. Default 0 keeps the editor functional in
		 * isolation (e.g. Storybook or share view).
		 */
		top: var(--editor-sticky-top, 0);
		z-index: 2;
		background: var(--bg-surface, #fff);
		border-bottom: 1px solid var(--border, #e5e7eb);
		flex-shrink: 0;
		/* overflow: hidden was previously used for CSS-transition-based collapse.
		   Now that the toolbar uses {#if} for toggling, it is no longer needed and
		   can interfere with sticky positioning when the toolbar wraps to two rows. */
	}

	.toolbar-toggle {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		height: 24px;
		border: none;
		background: transparent;
		color: var(--color-text-tertiary, #9ca3af);
		cursor: pointer;
		transition:
			color 0.15s,
			background 0.15s;
		padding: 0;
	}

	.toolbar-toggle:hover {
		color: var(--color-text-secondary, #6b7280);
		background: var(--bg-hover, rgba(0, 0, 0, 0.03));
	}

	/* Collapse strategy: when closed, the toolbar container is not rendered
	   at all via {#if}. This is more reliable than CSS tricks
	   (max-height/visibility), which collide with overflow-x: auto on mobile
	   and can leak through HMR/specificity problems. */
	.toolbar-slide {
		display: block;
	}

	.toolbar-area--centered .toolbar-toggle {
		max-width: var(--content-max-width, 616px);
		margin-left: auto;
		margin-right: auto;
	}

	.editor-wrapper {
		position: relative;
		display: flex;
		flex-direction: column;
		/*
		 * Height now flows from content (no more `height: 100%`).
		 * In the page-level scroll model the wrapper is a normal block
		 * inside .doc-page → giving it a fixed 100% would only resolve
		 * if every parent up to .app-shell had a defined height; Safari
		 * is strict about this and would collapse the toolbar/main split
		 * in some viewports. Min-height keeps the click target generous.
		 */
		min-height: 0;
		background: var(--bg-surface, #fff);
		color: var(--text-primary, #1a1a1a);
	}

	/* ── Editor main: scroll area + status strip ── */
	.editor-main {
		flex: 1;
		display: flex;
		flex-direction: column;
		min-height: 0;
	}

	.editor-content {
		/*
		 * Editor scroll has been moved up to the page-level scroll
		 * container (.doc-scroll in +page.svelte). Keeping `overflow-y:
		 * auto` here would create a nested scroll: the page would scroll
		 * meta/header/breadcrumbs, the editor would scroll its content
		 * separately, and the sticky toolbar inside the editor would
		 * stick to the *editor* viewport instead of the page's sticky
		 * breadcrumb bar. With this single shared scroll, the toolbar
		 * sticks at top:0 of .doc-scroll and lines up directly under the
		 * sticky breadcrumb bar.
		 */
		flex: 1;
		min-height: 0;
	}

	.editor-status-bar {
		position: fixed;
		left: var(--editor-fixed-inset-left, 0);
		right: 0;
		bottom: 0;
		z-index: 12;
		display: flex;
		justify-content: flex-end;
		align-items: center;
		min-height: 32px;
		padding: 6px 16px;
		padding-bottom: calc(6px + env(safe-area-inset-bottom, 0px));
		padding-right: max(16px, env(safe-area-inset-right, 0px));
		border-top: 1px solid var(--border, #e5e7eb);
		background: color-mix(in srgb, var(--bg-surface, #fff) 94%, transparent);
		backdrop-filter: blur(8px);
		font-size: 11px;
		line-height: 1.3;
		color: var(--text-secondary, #6b7280);
		user-select: none;
		pointer-events: none;
	}

	.editor-status-bar__stats {
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}

	/* ── Save indicator ── */
	.save-indicator {
		position: fixed;
		left: auto;
		right: max(16px, env(safe-area-inset-right, 0px));
		bottom: calc(40px + env(safe-area-inset-bottom, 0px));
		z-index: 13;
		font-size: 12px;
		color: var(--text-secondary, #6b7280);
		padding: 4px 10px;
		background: var(--bg-surface, #fff);
		border: 1px solid var(--border, #e5e7eb);
		border-radius: 12px;
		opacity: 0;
		transition: opacity 0.2s ease;
		pointer-events: none;
		user-select: none;
		white-space: nowrap;
	}

	.save-indicator.visible {
		opacity: 1;
	}

	:global(.editor-mention) {
		background: var(--color-accent-subtle, rgba(59, 130, 246, 0.12));
		color: var(--color-accent, #2563eb);
		border-radius: 4px;
		padding: 0 2px;
		font-weight: var(--font-weight-medium, 500);
	}

	/* Document mentions are navigable (see handleClickOn); signal it. User
	   mentions (data-id^="user:") keep the default cursor. */
	:global(.editor-mention[data-id^='doc:']) {
		cursor: pointer;
	}

	:global(.editor-mention[data-id^='doc:']:hover) {
		text-decoration: underline;
	}

	/* ── ProseMirror content styles ── */
	.editor-content :global(.ProseMirror) {
		min-height: 400px;
		padding: 24px 48px calc(40px + env(safe-area-inset-bottom, 0px));
		scroll-margin-top: var(--space-2, 8px);
		outline: none;
		font-family: var(--font-reading, var(--font-sans));
		font-size: var(--font-base-size, 16px);
		line-height: var(--line-height-reading, 1.6);
		letter-spacing: var(--letter-spacing-body, 0em);
		color: var(--text-primary, #1a1a1a);
	}

	.editor-content :global(.ProseMirror > * + *) {
		margin-top: 0.5em;
	}

	.editor-content :global(.ProseMirror h1) {
		font-size: var(--text-reading-h1, 2.441em);
		font-weight: 700;
		line-height: 1.15;
		letter-spacing: -0.02em;
		margin: 1.5em 0 0.4em;
	}

	.editor-content :global(.ProseMirror h2) {
		font-size: var(--text-reading-h2, 1.953em);
		font-weight: 600;
		line-height: 1.2;
		letter-spacing: -0.015em;
		margin: 1.4em 0 0.4em;
	}

	.editor-content :global(.ProseMirror h3) {
		font-size: var(--text-reading-h3, 1.563em);
		font-weight: 600;
		line-height: 1.25;
		letter-spacing: -0.01em;
		margin: 1.2em 0 0.3em;
	}

	.editor-content :global(.ProseMirror h4) {
		font-size: var(--text-reading-h4, 1.25em);
		font-weight: 600;
		line-height: 1.4;
		margin: 1.1em 0 0.25em;
		font-variant-caps: small-caps;
		letter-spacing: 0.02em;
		color: var(--text-primary, #1a1a1a);
	}

	.editor-content :global(.ProseMirror h5) {
		font-size: var(--text-reading-h5, 1em);
		font-weight: 600;
		line-height: 1.45;
		margin: 1em 0 0.2em;
		font-variant-caps: small-caps;
		letter-spacing: 0.03em;
		color: var(--text-secondary, #4b5563);
	}

	.editor-content :global(.ProseMirror h6) {
		font-size: 0.875em;
		font-weight: 600;
		line-height: 1.45;
		margin: 0.9em 0 0.2em;
		font-variant-caps: small-caps;
		letter-spacing: 0.04em;
		color: var(--text-secondary, #6b7280);
	}

	/* Deepest focused block (Focus extension) */
	.editor-content :global(.ProseMirror .has-block-focus) {
		border-radius: var(--radius-sm, 4px);
		outline: 2px solid var(--accent-tint, rgba(59, 130, 246, 0.35));
		outline-offset: 2px;
	}

	.editor-wrapper--no-block-focus .editor-content :global(.ProseMirror .has-block-focus) {
		outline: none;
		outline-offset: 0;
	}

	@media (prefers-reduced-motion: reduce) {
		.editor-content :global(.ProseMirror .has-block-focus) {
			outline-width: 1px;
		}

		.editor-wrapper--no-block-focus .editor-content :global(.ProseMirror .has-block-focus) {
			outline: none;
		}
	}

	.editor-content :global(.ProseMirror p) {
		margin: 0.4em 0;
	}

	.editor-content :global(.ProseMirror ul),
	.editor-content :global(.ProseMirror ol) {
		padding-left: 1.5em;
		margin: 0.5em 0;
	}

	.editor-content :global(.ProseMirror li) {
		margin: 0.2em 0;
	}

	.editor-content :global(.ProseMirror blockquote) {
		border-left: 3px solid var(--accent, #3b82f6);
		padding-left: 1em;
		margin: 0.75em 0;
		color: var(--text-secondary, #6b7280);
		font-style: italic;
	}

	/* ── Footnotes ─────────────────────────────────────────────── */
	.editor-content :global(.ProseMirror) {
		counter-reset: footnote-counter;
	}

	.editor-content :global(.ProseMirror span[data-type='footnote']) {
		counter-increment: footnote-counter;
		display: inline-block;
		position: relative;
		vertical-align: super;
		font-size: 0.7em;
		line-height: 1;
		font-variant-numeric: lining-nums;
		cursor: pointer;
		user-select: none;
		color: var(--color-accent, #6366f1);
		background: color-mix(in srgb, var(--color-accent, #6366f1) 10%, transparent);
		border-radius: 3px;
		padding: 0 3px;
		min-width: 1.2em;
		text-align: center;
		transition: background 0.1s;
	}

	.editor-content :global(.ProseMirror span[data-type='footnote'])::after {
		content: counter(footnote-counter);
	}

	.editor-content :global(.ProseMirror span[data-type='footnote']:hover),
	.editor-content :global(.ProseMirror span[data-type='footnote'].ProseMirror-selectednode) {
		background: color-mix(in srgb, var(--color-accent, #6366f1) 20%, transparent);
	}

	.editor-content :global(.ProseMirror code) {
		background: color-mix(in srgb, var(--code-bg, #1e1e2e) 12%, transparent);
		color: var(--code-class, inherit);
		border-radius: 3px;
		padding: 0.15em 0.35em;
		font-size: 0.875em;
		font-family: var(--font-reading-code, var(--font-mono));
	}

	.editor-content :global(.ProseMirror pre) {
		background: var(--code-bg, #1e1e2e);
		color: var(--code-text, #cdd6f4);
		border-radius: 8px;
		padding: 1em 1.25em;
		margin: 1em 0;
		overflow-x: auto;
		font-family: var(--font-reading-code, var(--font-mono));
		font-size: 14px;
		line-height: 1.6;
		border: 1px solid color-mix(in srgb, var(--color-border, #e5e7eb) 60%, transparent);
	}

	.editor-content :global(.ProseMirror pre code) {
		background: none;
		padding: 0;
		color: inherit;
		font-size: inherit;
		border-radius: 0;
	}

	.editor-content :global(.ProseMirror a) {
		color: var(--accent, #3b82f6);
		text-decoration: underline;
		cursor: pointer;
	}

	.editor-content :global(.ProseMirror a:hover) {
		opacity: 0.8;
	}

	.editor-content :global(.ProseMirror hr) {
		border: none;
		border-top: 2px solid var(--border, #e5e7eb);
		margin: 2em 0;
	}

	/* ── Collaboration cursors & selections ─────────────────────────────────
	   Builder: collaboration-provider.ts (orimoraCursorBuilder /
	   orimoraSelectionBuilder). Palette: hocuspocus.ts (8 × Hex).

	   All states (selection, caret, chip) use the same `--user-color`
	   custom property → a consistent "darker tone on a light background
	   of the same hue" across paragraph, list, heading, code block.       */

	/* Selection area: subtle background, no more inline-style override
	   (orimoraSelectionBuilder returns a class + CSS var) */
	.editor-content :global(.orimora-collab-selection) {
		background: color-mix(in srgb, var(--user-color, #6b7280) 16%, transparent);
		border-radius: 1px;
	}

	/* Caret span: just the vertical line, no space reservation */
	.editor-content :global(.orimora-collab-cursor) {
		position: relative;
		/* overflow: visible is required so the chip can extend out of the
		   span (especially for headings with a large font-size) */
		overflow: visible;
		margin-left: -1px;
		border-left: 2px solid var(--user-color, #6b7280);
		word-break: normal;
		pointer-events: none;
		/* Set font-size to 0: the span has no text content of its own
		   (only a word joiner U+2060), but must not increase the line height.
		   The chip uses px sizes, so it is independent of font-size. */
		font-size: 0;
	}

	/* Name chip: constant size independent of context (heading, paragraph…) */
	.editor-content :global(.orimora-collab-cursor__chip) {
		position: absolute;
		/* Always left-aligned to the caret line */
		left: -2px;
		/* Above the current line, no matter how large the heading font is.
		   We use a fixed px offset because font-size: 0 on the parent no
		   longer provides an em base. 20px ≈ one normal text line. */
		bottom: 20px;
		padding: 1px 5px 2px;
		font-size: 10px;
		font-weight: 600;
		line-height: 1.4;
		font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
		letter-spacing: 0.01em;
		white-space: nowrap;
		border-radius: 3px 3px 3px 0;
		color: var(--user-color, #6b7280);
		background: color-mix(in srgb, var(--user-color, #6b7280) 12%, white);
		border: 1px solid color-mix(in srgb, var(--user-color, #6b7280) 28%, transparent);
		box-shadow: 0 1px 4px color-mix(in srgb, var(--user-color, #6b7280) 18%, transparent);
		z-index: 10;
		user-select: none;
		pointer-events: none;
		/* Blip animation: fade in once on DOM mount, then fade out */
		animation: orimora-chip-blip 2s ease-out forwards;
	}

	.editor-content :global(.orimora-collab-cursor:hover .orimora-collab-cursor__chip) {
		animation: none;
		opacity: 1;
	}

	@keyframes orimora-chip-blip {
		0% {
			opacity: 0;
			transform: translateY(4px) scale(0.85);
		}
		12% {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
		78% {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
		100% {
			opacity: 0;
			transform: translateY(0) scale(1);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.editor-content :global(.orimora-collab-cursor__chip) {
			animation: none;
			opacity: 0;
		}
		.editor-content :global(.orimora-collab-cursor:hover .orimora-collab-cursor__chip) {
			opacity: 1;
		}
	}

	/* Task list */
	.editor-content :global(.ProseMirror ul[data-type='taskList']) {
		list-style: none;
		padding-left: 0.25em;
	}

	.editor-content :global(.ProseMirror ul[data-type='taskList'] li) {
		display: flex;
		align-items: flex-start;
		gap: 0.5em;
	}

	.editor-content :global(.ProseMirror ul[data-type='taskList'] li > label) {
		flex-shrink: 0;
		/* Vertically centre the 16px checkbox against the first text line,
		   independent of the (large) editor font size. px fallback for browsers
		   without the `lh` unit. */
		margin-top: 4px;
		margin-top: calc((1lh - 16px) / 2);
	}

	.editor-content :global(.ProseMirror ul[data-type='taskList'] li > div) {
		flex: 1;
		min-width: 0;
	}

	.editor-content :global(.ProseMirror ul[data-type='taskList'] input[type='checkbox']) {
		cursor: pointer;
		width: 16px;
		height: 16px;
		accent-color: var(--accent, #3b82f6);
	}

	/* Placeholder text */
	.editor-content :global(.ProseMirror .is-empty:not(:focus)::before),
	.editor-content :global(.ProseMirror .is-editor-empty:first-child::before) {
		content: attr(data-placeholder);
		color: var(--text-placeholder, #9ca3af);
		pointer-events: none;
		float: left;
		height: 0;
	}

	/* Text selection — same brand-tinted token as the app-wide `::selection`. */
	.editor-content :global(.ProseMirror ::selection) {
		background: var(--color-selection, rgba(0, 105, 219, 0.22));
	}

	/* ── Images ── */
	.editor-content :global(.ProseMirror img) {
		max-width: 100%;
		height: auto;
		border-radius: 6px;
		display: block;
		margin: 0.75em auto;
		cursor: default;
	}

	.editor-content :global(.ProseMirror img.ProseMirror-selectednode) {
		outline: 2px solid var(--accent, #3b82f6);
		outline-offset: 2px;
	}

	/* ── Embeds (YouTube / Vimeo / Figma) ── */
	.editor-content :global(.ProseMirror .block-embed) {
		margin: var(--space-4) 0;
		border-radius: var(--radius-md, 8px);
		overflow: hidden;
		background: var(--color-surface-muted, #f1f3f5);
		aspect-ratio: 16 / 9;
		max-width: 100%;
		position: relative;
	}

	.editor-content :global(.ProseMirror .block-embed iframe) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		border: 0;
		display: block;
	}

	.editor-content :global(.ProseMirror .block-embed.ProseMirror-selectednode) {
		outline: 2px solid var(--accent, #3b82f6);
		outline-offset: 2px;
	}

	.editor-content :global(.ProseMirror .block-embed--empty) {
		aspect-ratio: auto;
		min-height: 44px;
		padding: var(--space-3);
		font-size: var(--text-sm);
		color: var(--color-text-tertiary);
	}

	/* ── Mermaid ── */
	.editor-content :global(.ProseMirror .mermaid-block) {
		margin: var(--space-4) 0;
		border: 1px solid var(--color-border, #e8ebed);
		border-radius: var(--radius-md, 8px);
		overflow: hidden;
		background: var(--color-surface-muted, #f8f9fa);
	}

	.editor-content :global(.ProseMirror .mermaid-block.ProseMirror-selectednode) {
		outline: 2px solid var(--accent, #3b82f6);
		outline-offset: 2px;
	}

	.editor-content :global(.ProseMirror .mermaid-block__source) {
		display: block;
		width: 100%;
		box-sizing: border-box;
		min-height: 88px;
		padding: var(--space-2) var(--space-3);
		font-family: ui-monospace, monospace;
		font-size: var(--text-xs);
		line-height: 1.45;
		border: none;
		border-bottom: 1px solid var(--color-border, #e8ebed);
		background: var(--color-surface-raised, #fff);
		color: var(--color-text, #1a1a1a);
		resize: vertical;
	}

	.editor-content :global(.ProseMirror .mermaid-block__preview) {
		padding: var(--space-3);
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
	}

	.editor-content :global(.ProseMirror .mermaid-block__preview svg) {
		max-width: 100%;
		height: auto;
		display: block;
		margin: 0 auto;
	}

	.editor-content :global(.ProseMirror .mermaid-block__error) {
		font-size: var(--text-sm);
		color: var(--color-danger, #c62828);
		padding: var(--space-2);
	}

	.editor-content :global(.ProseMirror .mermaid-block--readonly .mermaid-block__preview) {
		padding: var(--space-4);
	}

	/* ── Tables ── */
	.editor-content :global(.ProseMirror table) {
		border-collapse: collapse;
		width: 100%;
		margin: var(--space-4) 0;
		font-size: var(--text-sm);
		overflow: auto;
		display: block;
	}

	.editor-content :global(.ProseMirror th),
	.editor-content :global(.ProseMirror td) {
		border: 1px solid var(--color-border, #e8ebed);
		padding: var(--space-2) var(--space-3);
		text-align: left;
		vertical-align: top;
		min-width: 60px;
		position: relative;
	}

	.editor-content :global(.ProseMirror th) {
		background: var(--color-bg-secondary, #f8f9fa);
		font-weight: var(--font-weight-semibold, 600);
		color: var(--color-text, #1a1a1a);
	}

	.editor-content :global(.ProseMirror .selectedCell::after) {
		background: var(--color-accent-subtle, #e8f0fe);
		content: '';
		inset: 0;
		pointer-events: none;
		position: absolute;
		z-index: 2;
	}

	.editor-content :global(.ProseMirror .column-resize-handle) {
		background: var(--color-accent, #0069db);
		bottom: -2px;
		pointer-events: none;
		position: absolute;
		right: -2px;
		top: 0;
		width: 4px;
	}

	/* ── Comment highlight mark ── */
	.editor-content :global(.editor-comment-highlight) {
		background: rgba(251, 211, 141, 0.45);
		border-bottom: 2px solid rgba(245, 158, 11, 0.7);
		border-radius: 2px;
		cursor: pointer;
	}

	/* ── Mobile responsive ── */
	@media (max-width: 767px) {
		.editor-content :global(.ProseMirror) {
			padding: 16px 16px calc(44px + env(safe-area-inset-bottom, 0px));
		}

		.save-indicator {
			bottom: calc(44px + env(safe-area-inset-bottom, 0px));
			right: max(12px, env(safe-area-inset-right, 0px));
		}
	}
</style>
