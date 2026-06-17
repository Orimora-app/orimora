<script lang="ts">
	import { findParentNode } from '@tiptap/core';
	import type { Editor } from '@tiptap/core';
	import * as m from '$lib/paraglide/messages.js';

	interface Props {
		editor: Editor | null;
		tick: number;
		centered?: boolean;
		onLinkClick: () => void;
		onEmbedClick: () => void;
	}

	let { editor, tick, centered = false, onLinkClick, onEmbedClick }: Props = $props();

	const findTableParent = findParentNode((node) => node.type.name === 'table');

	function isSelectionInTable(): boolean {
		if (!editor) return false;
		return findTableParent(editor.state.selection) !== undefined;
	}

	// Trigger the hidden file input that lives in Editor.svelte (persistent,
	// not tied to the collapsible toolbar). Same selector as slash-commands.
	function triggerImagePicker() {
		const input = document.querySelector<HTMLInputElement>('.editor-image-input');
		input?.click();
	}

	function insertMermaid() {
		if (!editor) return;
		editor.chain().focus().insertMermaidBlock().run();
	}

	function toolbarPointerDown(e: PointerEvent) {
		const t = e.target as HTMLElement | null;
		if (t?.closest('button')) {
			e.preventDefault();
		}
	}
</script>

<div
	class="toolbar"
	class:toolbar--centered={centered}
	role="toolbar"
	tabindex="-1"
	aria-label={m.editor_toolbar_aria()}
	onpointerdown={toolbarPointerDown}
>
	<button
		class="toolbar-btn"
		onclick={() => editor?.chain().focus().undo().run()}
		disabled={!editor || tick < 0 || !editor.can().undo()}
		title={m.editor_toolbar_undo()}
		aria-label={m.editor_toolbar_undo()}
	>
		<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<path
				d="M9 14L4 9l5-5"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
			<path
				d="M4 9h11a5 5 0 0 1 0 10h-3"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
	</button>
	<button
		class="toolbar-btn"
		onclick={() => editor?.chain().focus().redo().run()}
		disabled={!editor || tick < 0 || !editor.can().redo()}
		title={m.editor_toolbar_redo()}
		aria-label={m.editor_toolbar_redo()}
	>
		<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
			<path
				d="M15 14l5-5-5-5"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
			<path
				d="M20 9H9a5 5 0 0 0 0 10h3"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			/>
		</svg>
	</button>

	<span class="toolbar-divider" aria-hidden="true"></span>

	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('bold')}
		onclick={() => editor?.chain().focus().toggleBold().run()}
		title={m.editor_toolbar_bold()}
		aria-label={m.editor_toolbar_bold()}
		aria-pressed={tick >= 0 && editor?.isActive('bold')}
	>
		<strong>B</strong>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('italic')}
		onclick={() => editor?.chain().focus().toggleItalic().run()}
		title={m.editor_toolbar_italic()}
		aria-label={m.editor_toolbar_italic()}
		aria-pressed={tick >= 0 && editor?.isActive('italic')}
	>
		<em>I</em>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('underline')}
		onclick={() => editor?.chain().focus().toggleUnderline().run()}
		title={m.editor_toolbar_underline()}
		aria-label={m.editor_toolbar_underline()}
		aria-pressed={tick >= 0 && editor?.isActive('underline')}
	>
		<span style="text-decoration:underline">U</span>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('strike')}
		onclick={() => editor?.chain().focus().toggleStrike().run()}
		title={m.editor_toolbar_strikethrough()}
		aria-label={m.editor_toolbar_strikethrough()}
		aria-pressed={tick >= 0 && editor?.isActive('strike')}
	>
		<s>S</s>
	</button>

	<span class="toolbar-divider" aria-hidden="true"></span>

	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('heading', { level: 1 })}
		onclick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
		title={m.editor_toolbar_heading_1()}
		aria-label={m.editor_toolbar_heading_1()}
		aria-pressed={tick >= 0 && editor?.isActive('heading', { level: 1 })}>H1</button
	>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('heading', { level: 2 })}
		onclick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
		title={m.editor_toolbar_heading_2()}
		aria-label={m.editor_toolbar_heading_2()}
		aria-pressed={tick >= 0 && editor?.isActive('heading', { level: 2 })}>H2</button
	>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('heading', { level: 3 })}
		onclick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
		title={m.editor_toolbar_heading_3()}
		aria-label={m.editor_toolbar_heading_3()}
		aria-pressed={tick >= 0 && editor?.isActive('heading', { level: 3 })}>H3</button
	>

	<span class="toolbar-divider" aria-hidden="true"></span>

	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('bulletList')}
		onclick={() => editor?.chain().focus().toggleBulletList().run()}
		title={m.editor_toolbar_bullet_list()}
		aria-label={m.editor_toolbar_bullet_list()}
		aria-pressed={tick >= 0 && editor?.isActive('bulletList')}
	>
		<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<circle cx="4" cy="6" r="2" /><rect x="8" y="5" width="13" height="2" rx="1" />
			<circle cx="4" cy="12" r="2" /><rect x="8" y="11" width="13" height="2" rx="1" />
			<circle cx="4" cy="18" r="2" /><rect x="8" y="17" width="13" height="2" rx="1" />
		</svg>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('orderedList')}
		onclick={() => editor?.chain().focus().toggleOrderedList().run()}
		title={m.editor_toolbar_ordered_list()}
		aria-label={m.editor_toolbar_ordered_list()}
		aria-pressed={tick >= 0 && editor?.isActive('orderedList')}
	>
		<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<text x="2" y="8" font-size="8" font-weight="bold">1.</text>
			<rect x="9" y="5" width="12" height="2" rx="1" />
			<text x="2" y="14" font-size="8" font-weight="bold">2.</text>
			<rect x="9" y="11" width="12" height="2" rx="1" />
			<text x="2" y="20" font-size="8" font-weight="bold">3.</text>
			<rect x="9" y="17" width="12" height="2" rx="1" />
		</svg>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('taskList')}
		onclick={() => editor?.chain().focus().toggleTaskList().run()}
		title={m.editor_toolbar_task_list()}
		aria-label={m.editor_toolbar_task_list()}
		aria-pressed={tick >= 0 && editor?.isActive('taskList')}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<rect x="3" y="4" width="7" height="7" rx="1" />
			<polyline points="5,7.5 6.5,9 9,6" />
			<rect x="3" y="14" width="7" height="7" rx="1" />
			<line x1="14" y1="7" x2="21" y2="7" />
			<line x1="14" y1="17" x2="21" y2="17" />
		</svg>
	</button>

	<span class="toolbar-divider" aria-hidden="true"></span>

	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('blockquote')}
		onclick={() => editor?.chain().focus().toggleBlockquote().run()}
		title={m.editor_toolbar_blockquote()}
		aria-label={m.editor_toolbar_blockquote()}
		aria-pressed={tick >= 0 && editor?.isActive('blockquote')}
	>
		<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<path d="M3 6h18v2H3zM7 10v8l4-4H7zm10 0v8l-4-4h4z" opacity=".5" />
			<path
				d="M6 10c0-1.1.9-2 2-2s2 .9 2 2v4l-3 3-1-1 2.5-2.5V10H6zm10 0c0-1.1-.9-2-2-2s-2 .9-2 2v4l3 3 1-1-2.5-2.5V10h2z"
			/>
		</svg>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('codeBlock')}
		onclick={() => editor?.chain().focus().toggleCodeBlock().run()}
		title={m.editor_toolbar_code_block()}
		aria-label={m.editor_toolbar_code_block()}
		aria-pressed={tick >= 0 && editor?.isActive('codeBlock')}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<polyline points="16 18 22 12 16 6" />
			<polyline points="8 6 2 12 8 18" />
		</svg>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && isSelectionInTable()}
		onclick={() =>
			editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
		title={m.editor_toolbar_insert_table()}
		aria-label={m.editor_toolbar_insert_table()}
		aria-pressed={tick >= 0 && isSelectionInTable()}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.75"
			aria-hidden="true"
		>
			<rect x="3" y="3" width="18" height="18" rx="1" />
			<line x1="3" y1="9" x2="21" y2="9" />
			<line x1="3" y1="15" x2="21" y2="15" />
			<line x1="9" y1="3" x2="9" y2="21" />
			<line x1="15" y1="3" x2="15" y2="21" />
		</svg>
	</button>

	<span class="toolbar-divider" aria-hidden="true"></span>

	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('link')}
		onclick={() => void onLinkClick()}
		title={m.editor_bubble_link()}
		aria-label={m.editor_bubble_link()}
		aria-pressed={tick >= 0 && editor?.isActive('link')}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
			<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
		</svg>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('blockEmbed')}
		onclick={onEmbedClick}
		title={m.editor_toolbar_embed()}
		aria-label={m.editor_toolbar_insert_embed()}
		aria-pressed={tick >= 0 && editor?.isActive('blockEmbed')}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<rect x="2" y="4" width="20" height="16" rx="2" />
			<polygon points="10,9 10,15 16,12" fill="currentColor" stroke="none" />
		</svg>
	</button>
	<button
		class="toolbar-btn"
		class:active={tick >= 0 && editor?.isActive('mermaidBlock')}
		onclick={insertMermaid}
		title={m.editor_toolbar_mermaid()}
		aria-label={m.editor_toolbar_insert_mermaid()}
		aria-pressed={tick >= 0 && editor?.isActive('mermaidBlock')}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<path d="M4 6h6v4H4zM14 6h6v4h-6zM4 14h6v4H4zM14 14h6v4h-6z" />
			<path d="M10 8h4M12 10v4M10 16h4" />
		</svg>
	</button>
	<button
		class="toolbar-btn"
		onclick={() => editor?.chain().focus().setHorizontalRule().run()}
		title={m.editor_toolbar_horizontal_rule()}
		aria-label={m.editor_toolbar_horizontal_rule()}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<line x1="3" y1="12" x2="21" y2="12" />
		</svg>
	</button>

	<span class="toolbar-divider" aria-hidden="true"></span>

	<button
		class="toolbar-btn"
		onclick={triggerImagePicker}
		title={m.editor_toolbar_insert_image()}
		aria-label={m.editor_toolbar_insert_image()}
	>
		<svg
			width="14"
			height="14"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"
		>
			<rect x="3" y="3" width="18" height="18" rx="2" />
			<circle cx="8.5" cy="8.5" r="1.5" />
			<polyline points="21 15 16 10 5 21" />
		</svg>
	</button>
</div>

<style>
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
		padding: 6px 12px;
		background: var(--bg-surface, #fff);
		flex-shrink: 0;
	}

	.toolbar--centered {
		max-width: var(--content-max-width, 616px);
		margin-left: auto;
		margin-right: auto;
		padding: 6px 0;
	}

	.toolbar-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		padding: 0 8px;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--text-primary, #1a1a1a);
		font-size: 13px;
		font-family: inherit;
		cursor: pointer;
		transition:
			background 0.1s,
			color 0.1s;
		white-space: nowrap;
		line-height: 1;
	}

	.toolbar-btn:hover:not(:disabled) {
		background: var(--bg-hover, rgba(0, 0, 0, 0.06));
	}

	.toolbar-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.toolbar-btn.active {
		background: var(--accent-tint, rgba(59, 130, 246, 0.12));
		color: var(--accent, #3b82f6);
	}

	.toolbar-divider {
		display: inline-block;
		width: 1px;
		height: 20px;
		background: var(--border, #e5e7eb);
		margin: 0 4px;
		align-self: center;
		flex-shrink: 0;
	}

	@media (max-width: 767px) {
		.toolbar {
			flex-wrap: nowrap;
			overflow-x: auto;
			overflow-y: hidden;
			scrollbar-width: none;
			-webkit-overflow-scrolling: touch;
			gap: 1px;
			padding: 4px 8px;
			max-width: 100%;
			box-sizing: border-box;
		}

		.toolbar::-webkit-scrollbar {
			display: none;
		}

		.toolbar--centered {
			max-width: 100%;
		}

		.toolbar-btn {
			min-width: 44px;
			min-height: 44px;
			flex-shrink: 0;
		}

		.toolbar-divider {
			flex-shrink: 0;
		}
	}
</style>
