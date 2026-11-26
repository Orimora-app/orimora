<script lang="ts">
	/**
	 * Right-click + Shift+F10 context menu for editor blocks. Mirrors the sidebar
	 * context-menu pattern (bits-ui `ContextMenu` + global `.ctx-menu*` classes)
	 * for visual parity, but is BLOCK/NODE-focused — it complements the bubble
	 * menu (inline marks) rather than duplicating it.
	 *
	 * Conditional native fallback: a capture-phase `contextmenu` listener on the
	 * ProseMirror DOM decides whether our menu opens at all. When the click is not
	 * on an actionable top-level block (read-only, no block, or inside a table —
	 * which has its own float menu) it stops the event WITHOUT preventDefault, so
	 * it never reaches the bits-ui Trigger on the wrapper and the browser's native
	 * menu (spellcheck, paste, …) shows instead.
	 */
	import { ContextMenu } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import * as m from '#lib/paraglide/messages.js';
	import MenuIcon from '../sidebar/MenuIcon.svelte';
	import {
		topLevelBlockAt,
		slugifyHeading,
		collectHeadingIds,
		ensureUniqueId,
	} from './block-actions';
	import {
		copyTextToClipboard,
		copyRichToClipboard,
		readClipboardContent,
	} from '#lib/browser/clipboard.ts';
	import { formatShortcut } from '#lib/utils/platform.ts';
	import DOMPurify from 'dompurify';
	import { htmlToContentNode, markdownToContentNode } from './ai-insert';
	import { looksLikeMarkdownBlock } from './markdown-paste';
	import { normalizePastedText } from './paste-sanitizer';
	import { toast } from '#lib/stores/toast.svelte.ts';

	interface TriggerArgs {
		props: Record<string, unknown>;
	}
	interface Props {
		editor: Editor | null;
		documentId: string | null;
		trigger: Snippet<[TriggerArgs]>;
	}
	let { editor, documentId, trigger }: Props = $props();

	// Document position of the block under the last right-click. Set by the
	// capture-phase listener BEFORE the event reaches the bits-ui Trigger.
	let targetPos = $state<number | null>(null);

	// Whether a non-empty text selection existed when the menu opened — gates
	// Cut/Copy (captured alongside targetPos; editor state is not a rune).
	let hasSelection = $state(false);

	const block = $derived.by(() => {
		if (!editor || targetPos === null) return null;
		const info = topLevelBlockAt(editor.state, targetPos);
		if (!info) return null;
		const typeName = info.node.type.name;
		return {
			pos: targetPos,
			typeName,
			isTextblock: typeName === 'paragraph' || typeName === 'heading',
			isHeading: typeName === 'heading',
			level: typeName === 'heading' ? (info.node.attrs.level as number) : null,
			canDelete: editor.state.doc.childCount > 1,
		};
	});

	$effect(() => {
		const view = editor?.view;
		if (!view) return;
		const dom = view.dom;
		const onContextMenu = (e: MouseEvent) => {
			if (!editor?.isEditable) {
				// Read mode → native menu (copy/spellcheck). Must stop propagation:
				// otherwise the event reaches the always-mounted bits-ui Trigger,
				// which suppresses the native menu — and after an editable→readonly
				// toggle stale targetPos would even show the full menu (critic H-1).
				e.stopImmediatePropagation();
				return;
			}
			const coords = view.posAtCoords({ left: e.clientX, top: e.clientY });
			const info = coords ? topLevelBlockAt(editor.state, coords.pos) : null;
			if (!info || info.node.type.name === 'table') {
				e.stopImmediatePropagation();
				return;
			}
			targetPos = coords!.pos;
			hasSelection = !editor.state.selection.empty;
			// fall through: event bubbles to the bits-ui Trigger, which opens the
			// menu anchored at the pointer.
		};
		dom.addEventListener('contextmenu', onContextMenu, true);
		return () => dom.removeEventListener('contextmenu', onContextMenu, true);
	});

	/**
	 * UX-E: clipboard actions. Copy/Cut serialize the ProseMirror selection to
	 * text/html + text/plain so formatting survives a round-trip; the menu
	 * click stole focus, so every action re-focuses the editor first (the PM
	 * selection itself is untouched by the menu).
	 */
	async function copySelection(cut: boolean): Promise<void> {
		if (!editor || editor.state.selection.empty) return;
		// Snapshot BEFORE the async clipboard write: a slow write or a remote
		// collab transaction could move the selection, and cut is destructive
		// (critic M-2).
		const saved = editor.state.selection;
		// ProseMirror's own clipboard serializer: keeps open-slice context
		// (data-pm-slice) and leaf text, exactly like native ⌘C (critic M-1).
		const { dom, text } = editor.view.serializeForClipboard(saved.content());
		const container = document.createElement('div');
		container.appendChild(dom);
		const ok = await copyRichToClipboard(container.innerHTML, text);
		if (!ok) {
			toast.error(m.editor_ctx_clipboard_error());
			return;
		}
		if (cut) {
			// Only delete if the selection is still the one we copied — a silent
			// no-op beats deleting a range the user no longer has selected.
			if (editor.state.selection.eq(saved)) {
				editor.chain().focus().deleteSelection().run();
			}
		} else {
			editor.chain().focus().run();
		}
	}

	/**
	 * Paste via the async Clipboard API (the only way to paste programmatically:
	 * Chromium prompts once, Safari accepts the menu click as the required user
	 * gesture, older Firefox has no read()). Unavailable/denied → hint toast
	 * instead of silently doing nothing. HTML is sanitized before insertion;
	 * plain text goes through the Markdown-paste gate from UX-B.
	 */
	async function pasteFromClipboard(): Promise<void> {
		if (!editor) return;
		const content = await readClipboardContent();
		if (content === null) {
			// API unavailable or permission denied — point to the native shortcut.
			toast.info(m.editor_ctx_paste_hint());
			return;
		}
		if (!content.html && !content.text) {
			// Access worked, there is just nothing to paste (critic N-1).
			toast.info(m.editor_ctx_clipboard_empty());
			return;
		}
		// Strings would be routed through tiptap-markdown's insertContent patch
		// (escapes HTML) — always insert pre-parsed nodes instead (see ai-insert).
		let node = null;
		if (content.html) {
			const clean = DOMPurify.sanitize(content.html, { USE_PROFILES: { html: true } });
			node = htmlToContentNode(clean, editor);
		} else if (content.text) {
			const text = normalizePastedText(content.text);
			if (looksLikeMarkdownBlock(text)) {
				node = markdownToContentNode(text, editor, { llmHeuristics: false });
			} else {
				const escaped = text
					.replace(/&/g, '&amp;')
					.replace(/</g, '&lt;')
					.replace(/>/g, '&gt;');
				const html = escaped
					.split(/\n{2,}/)
					.map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
					.join('');
				node = htmlToContentNode(html, editor);
			}
		}
		if (!node) {
			toast.info(m.editor_ctx_clipboard_empty());
			return;
		}
		editor.chain().focus().insertContent(node).run();
	}

	function turnIntoParagraph() {
		if (block) editor?.chain().focus().setTextSelection(block.pos).setParagraph().run();
	}
	function turnIntoHeading(level: 1 | 2 | 3) {
		if (block) editor?.chain().focus().setTextSelection(block.pos).setHeading({ level }).run();
	}
	function duplicate() {
		if (block) editor?.commands.duplicateBlockAt(block.pos);
	}
	function remove() {
		if (block?.canDelete) editor?.commands.deleteBlockAt(block.pos);
	}
	async function copyHeadingLink() {
		if (!editor || !block?.isHeading || !documentId) return;
		const info = topLevelBlockAt(editor.state, block.pos);
		if (!info) return;
		let id = typeof info.node.attrs.id === 'string' ? info.node.attrs.id : null;
		if (!id) {
			// Headings created in the editor have no anchor yet — mint a stable,
			// unique slug so the copied link actually resolves.
			id = ensureUniqueId(
				slugifyHeading(info.node.textContent),
				collectHeadingIds(editor.state.doc)
			);
			editor
				.chain()
				.focus()
				.setTextSelection(block.pos)
				.updateAttributes('heading', { id })
				.run();
		}
		const url = `${window.location.origin}/doc/${documentId}#${id}`;
		const ok = await copyTextToClipboard(url);
		if (ok) toast.success(m.editor_ctx_copy_link_success());
		else toast.error(m.editor_ctx_copy_link_error());
	}
</script>

<ContextMenu.Root>
	<ContextMenu.Trigger>
		{#snippet child({ props })}
			{@render trigger({ props })}
		{/snippet}
	</ContextMenu.Trigger>

	<ContextMenu.Portal>
		<ContextMenu.Content class="ctx-menu" aria-label={m.editor_ctx_aria()}>
			{#if block}
				<ContextMenu.Item
					class="ctx-menu__item"
					disabled={!hasSelection}
					onSelect={() => void copySelection(true)}
				>
					<MenuIcon name="cut" />
					{m.editor_ctx_cut()}
					<span class="ctx-shortcut" aria-hidden="true">
						{formatShortcut('mod', 'x')}
					</span>
				</ContextMenu.Item>
				<ContextMenu.Item
					class="ctx-menu__item"
					disabled={!hasSelection}
					onSelect={() => void copySelection(false)}
				>
					<MenuIcon name="duplicate" />
					{m.editor_ctx_copy()}
					<span class="ctx-shortcut" aria-hidden="true">
						{formatShortcut('mod', 'c')}
					</span>
				</ContextMenu.Item>
				<ContextMenu.Item class="ctx-menu__item" onSelect={() => void pasteFromClipboard()}>
					<MenuIcon name="paste" />
					{m.editor_ctx_paste()}
					<span class="ctx-shortcut" aria-hidden="true">
						{formatShortcut('mod', 'v')}
					</span>
				</ContextMenu.Item>

				<ContextMenu.Separator class="ctx-menu__separator" />
				<ContextMenu.Item class="ctx-menu__item" onSelect={duplicate}>
					<MenuIcon name="duplicate" />
					{m.editor_ctx_duplicate()}
				</ContextMenu.Item>

				{#if block.isTextblock}
					<ContextMenu.Sub>
						<ContextMenu.SubTrigger class="ctx-menu__item">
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
								<path d="M6 4v16" />
								<path d="M18 4v16" />
								<path d="M6 12h12" />
							</svg>
							{m.editor_bubble_turn_into()}
							<svg
								width="12"
								height="12"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
								style="margin-left:auto;opacity:0.5"
							>
								<path d="m9 18 6-6-6-6" />
							</svg>
						</ContextMenu.SubTrigger>
						<ContextMenu.SubContent class="ctx-menu">
							<ContextMenu.Item class="ctx-menu__item" onSelect={turnIntoParagraph}>
								<span class="ctx-glyph">¶</span>
								{m.editor_bubble_paragraph()}
								{#if block.typeName === 'paragraph'}<span class="ctx-check">
										✓
									</span>{/if}
							</ContextMenu.Item>
							<ContextMenu.Item
								class="ctx-menu__item"
								onSelect={() => turnIntoHeading(1)}
							>
								<span class="ctx-glyph">H1</span>
								{m.editor_toolbar_heading_1()}
								{#if block.level === 1}<span class="ctx-check">✓</span>{/if}
							</ContextMenu.Item>
							<ContextMenu.Item
								class="ctx-menu__item"
								onSelect={() => turnIntoHeading(2)}
							>
								<span class="ctx-glyph">H2</span>
								{m.editor_toolbar_heading_2()}
								{#if block.level === 2}<span class="ctx-check">✓</span>{/if}
							</ContextMenu.Item>
							<ContextMenu.Item
								class="ctx-menu__item"
								onSelect={() => turnIntoHeading(3)}
							>
								<span class="ctx-glyph">H3</span>
								{m.editor_toolbar_heading_3()}
								{#if block.level === 3}<span class="ctx-check">✓</span>{/if}
							</ContextMenu.Item>
						</ContextMenu.SubContent>
					</ContextMenu.Sub>
				{/if}

				{#if block.isHeading && documentId}
					<ContextMenu.Item
						class="ctx-menu__item"
						onSelect={() => void copyHeadingLink()}
					>
						<MenuIcon name="link" />
						{m.editor_ctx_copy_link()}
					</ContextMenu.Item>
				{/if}

				<ContextMenu.Separator class="ctx-menu__separator" />
				<ContextMenu.Item
					class="ctx-menu__item ctx-menu__item--danger"
					disabled={!block.canDelete}
					onSelect={remove}
				>
					<MenuIcon name="trash" />
					{m.editor_ctx_delete()}
				</ContextMenu.Item>
			{/if}
		</ContextMenu.Content>
	</ContextMenu.Portal>
</ContextMenu.Root>

<style>
	/*
	 * Scoped to this component but the menu items live inside bits-ui's portalled
	 * Content, so these helpers target the small inline spans we render directly.
	 * The :global wrapper is needed because the spans sit inside library nodes.
	 */
	:global(.ctx-glyph) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 22px;
		font-size: 11px;
		font-weight: 600;
		opacity: 0.7;
	}
	:global(.ctx-check) {
		margin-left: auto;
		color: var(--accent, #3b82f6);
	}
	:global(.ctx-shortcut) {
		margin-left: auto;
		font-size: 11px;
		opacity: 0.45;
	}
</style>
