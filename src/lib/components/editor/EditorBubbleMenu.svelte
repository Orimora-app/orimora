<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import * as m from '$lib/paraglide/messages.js';
	import { openSelectionAiPopup } from './selection-ai';

	interface Props {
		editor: Editor | null;
		tick: number;
		el?: HTMLDivElement;
		onLinkClick: () => void;
		onAddComment?: (commentId: string, anchorText: string) => void;
	}

	let { editor, tick, el = $bindable(), onLinkClick, onAddComment }: Props = $props();

	/**
	 * The "Turn into" block-type dropdown. Hand-rolled (no bits-ui / Portal) on
	 * purpose: the bubble menu relies on `mousedown.preventDefault()` (see
	 * toolbarMouseDown) to keep the ProseMirror selection alive while the toolbar
	 * is clicked. A portalled menu would render outside this <div>, lose that
	 * guard, and collapse the selection — so the dropdown stays a child of the
	 * toolbar and inherits the same focus protection.
	 */
	let turnIntoOpen = $state(false);

	// `tick` bumps on every editor transaction; reading it makes this label
	// recompute as the cursor moves between blocks.
	const currentBlockLabel = $derived.by(() => {
		void tick;
		if (!editor) return m.editor_bubble_paragraph();
		if (editor.isActive('heading', { level: 1 })) return 'H1';
		if (editor.isActive('heading', { level: 2 })) return 'H2';
		if (editor.isActive('heading', { level: 3 })) return 'H3';
		return m.editor_bubble_paragraph();
	});

	function setParagraph() {
		editor?.chain().focus().setParagraph().run();
		turnIntoOpen = false;
	}

	function setHeading(level: 1 | 2 | 3) {
		editor?.chain().focus().toggleHeading({ level }).run();
		turnIntoOpen = false;
	}

	/**
	 * Prevents editor blur when the user clicks any part of the toolbar.
	 *
	 * WHY mousedown, NOT pointerdown:
	 * The W3C Pointer Events spec says that if you call preventDefault() on
	 * pointerdown, the browser must cancel the subsequent mousedown/mouseup/click
	 * events. Chrome deviates from the spec and fires click on <button> elements
	 * anyway, but Safari follows the spec strictly — so onpointerdown.preventDefault()
	 * silently swallows onclick handlers in Safari.
	 *
	 * mousedown.preventDefault(), on the other hand, keeps focus in the editor
	 * without cancelling the click event chain. The editor commands each call
	 * .focus() in their chain, so focus is always restored after the action runs.
	 */
	function toolbarMouseDown(e: MouseEvent) {
		e.preventDefault();
	}

	// Close the Turn-into dropdown on outside click or Escape. Clicks inside the
	// toolbar are ignored so the toggle button and the menu items keep working;
	// `preventDefault` on the toolbar doesn't stop propagation, so this window
	// listener still sees in-toolbar pointerdowns and must guard against them.
	$effect(() => {
		if (!turnIntoOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			if (el && e.target instanceof Node && el.contains(e.target)) return;
			turnIntoOpen = false;
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape') turnIntoOpen = false;
		};
		window.addEventListener('pointerdown', onPointerDown, true);
		window.addEventListener('keydown', onKeyDown);
		return () => {
			window.removeEventListener('pointerdown', onPointerDown, true);
			window.removeEventListener('keydown', onKeyDown);
		};
	});
</script>

<div
	bind:this={el}
	class="bubble-menu"
	role="toolbar"
	tabindex="-1"
	aria-label={m.editor_toolbar_aria()}
	onmousedown={toolbarMouseDown}
>
	<div class="bubble-turn-into">
		<button
			class="bubble-btn bubble-btn--turn-into"
			class:active={turnIntoOpen}
			onclick={() => (turnIntoOpen = !turnIntoOpen)}
			title={m.editor_bubble_turn_into()}
			aria-label={m.editor_bubble_turn_into()}
			aria-haspopup="menu"
			aria-expanded={turnIntoOpen}
		>
			<span class="bubble-turn-into__label">{currentBlockLabel}</span>
			<svg
				width="9"
				height="9"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="3"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
			>
				<path d="m6 9 6 6 6-6" />
			</svg>
		</button>
		{#if turnIntoOpen}
			<div class="bubble-dropdown" role="menu" aria-label={m.editor_bubble_turn_into()}>
				<button
					class="bubble-dropdown__item"
					class:active={tick >= 0 && editor?.isActive('paragraph')}
					role="menuitem"
					onclick={setParagraph}
				>
					<span class="bubble-dropdown__icon">¶</span>
					{m.editor_bubble_paragraph()}
				</button>
				<button
					class="bubble-dropdown__item"
					class:active={tick >= 0 && editor?.isActive('heading', { level: 1 })}
					role="menuitem"
					onclick={() => setHeading(1)}
				>
					<span class="bubble-dropdown__icon">H1</span>
					{m.editor_toolbar_heading_1()}
				</button>
				<button
					class="bubble-dropdown__item"
					class:active={tick >= 0 && editor?.isActive('heading', { level: 2 })}
					role="menuitem"
					onclick={() => setHeading(2)}
				>
					<span class="bubble-dropdown__icon">H2</span>
					{m.editor_toolbar_heading_2()}
				</button>
				<button
					class="bubble-dropdown__item"
					class:active={tick >= 0 && editor?.isActive('heading', { level: 3 })}
					role="menuitem"
					onclick={() => setHeading(3)}
				>
					<span class="bubble-dropdown__icon">H3</span>
					{m.editor_toolbar_heading_3()}
				</button>
			</div>
		{/if}
	</div>
	<div class="bubble-divider" aria-hidden="true"></div>
	<button
		class="bubble-btn"
		class:active={tick >= 0 && editor?.isActive('bold')}
		onclick={() => editor?.chain().focus().toggleBold().run()}
		title={m.editor_toolbar_bold()}
		aria-label={m.editor_toolbar_bold()}
		aria-pressed={tick >= 0 && editor?.isActive('bold')}
	>
		<strong>B</strong>
	</button>
	<button
		class="bubble-btn"
		class:active={tick >= 0 && editor?.isActive('italic')}
		onclick={() => editor?.chain().focus().toggleItalic().run()}
		title={m.editor_toolbar_italic()}
		aria-label={m.editor_toolbar_italic()}
		aria-pressed={tick >= 0 && editor?.isActive('italic')}
	>
		<em>I</em>
	</button>
	<button
		class="bubble-btn"
		class:active={tick >= 0 && editor?.isActive('underline')}
		onclick={() => editor?.chain().focus().toggleUnderline().run()}
		title={m.editor_toolbar_underline()}
		aria-label={m.editor_toolbar_underline()}
		aria-pressed={tick >= 0 && editor?.isActive('underline')}
	>
		<span style="text-decoration:underline">U</span>
	</button>
	<button
		class="bubble-btn"
		class:active={tick >= 0 && editor?.isActive('highlight')}
		onclick={() => editor?.chain().focus().toggleHighlight().run()}
		title={m.editor_toolbar_highlight()}
		aria-label={m.editor_toolbar_highlight()}
		aria-pressed={tick >= 0 && editor?.isActive('highlight')}
	>
		<mark>H</mark>
	</button>
	<button
		class="bubble-btn"
		class:active={tick >= 0 && editor?.isActive('subscript')}
		onclick={() => editor?.chain().focus().toggleSubscript().run()}
		title={m.editor_toolbar_subscript()}
		aria-label={m.editor_toolbar_subscript()}
		aria-pressed={tick >= 0 && editor?.isActive('subscript')}
	>
		<span>X<sub>2</sub></span>
	</button>
	<button
		class="bubble-btn"
		class:active={tick >= 0 && editor?.isActive('superscript')}
		onclick={() => editor?.chain().focus().toggleSuperscript().run()}
		title={m.editor_toolbar_superscript()}
		aria-label={m.editor_toolbar_superscript()}
		aria-pressed={tick >= 0 && editor?.isActive('superscript')}
	>
		<span>X<sup>2</sup></span>
	</button>
	<button
		class="bubble-btn"
		class:active={tick >= 0 && editor?.isActive('link')}
		onclick={() => void onLinkClick()}
		title={m.editor_bubble_link()}
		aria-label={m.editor_bubble_link()}
		aria-pressed={tick >= 0 && editor?.isActive('link')}
	>
		<svg
			width="12"
			height="12"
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
		class="bubble-btn"
		onclick={() => {
			if (!editor) return;
			const commentId = crypto.randomUUID();
			const { from, to } = editor.state.selection;
			const anchorText = editor.state.doc.textBetween(from, to, ' ');
			editor.chain().focus().setCommentMark(commentId).run();
			onAddComment?.(commentId, anchorText);
		}}
		title={m.editor_bubble_add_comment()}
		aria-label={m.editor_bubble_add_comment()}
	>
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
		>
			<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
		</svg>
	</button>
	<div class="bubble-divider" aria-hidden="true"></div>
	<button
		class="bubble-btn bubble-btn--ai"
		onclick={() => {
			if (editor) openSelectionAiPopup(editor);
		}}
		title={m.selection_ai_btn_label()}
		aria-label={m.selection_ai_btn_label()}
	>
		✨
	</button>
</div>

<style>
	.bubble-menu {
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 4px 6px;
		background: var(--bg-elevated, #fff);
		border: 1px solid var(--border, #e5e7eb);
		border-radius: 6px;
		box-shadow:
			0 4px 12px rgba(0, 0, 0, 0.1),
			0 1px 3px rgba(0, 0, 0, 0.08);
		/*
		 * Park the menu OFF-SCREEN by default. Tippy/Floating-UI will overwrite
		 * top/left/position via inline styles once it has a real selection to
		 * anchor against. Until then, even a stray `pointer-events: auto`
		 * (which our previous `[style*='opacity: 1']` selector could trigger
		 * during Tippy's animation pipeline) cannot intercept clicks meant
		 * for the editor underneath.
		 *
		 * Why not just rely on `visibility: hidden`? Because the bubble menu
		 * extension sets `visibility: visible` inside the same animation frame
		 * it calls `appendChild()` — there is a small window where the element
		 * is in the DOM, visible, with NO top/left set yet. With our previous
		 * `position: absolute; (no top/left)` defaults, that window left a
		 * fully-clickable transparent box at the top-left corner of the
		 * editor wrapper. After document switch (when the bubble menu div is
		 * recreated and reattached), this could happen on the very first
		 * selection-update — silently swallowing the user's click into the
		 * editor body.
		 */
		visibility: hidden;
		pointer-events: none;
		position: fixed;
		top: -9999px;
		left: -9999px;
		z-index: 50;
	}

	/*
	 * Re-enable pointer events ONLY when the bubble menu is actually shown.
	 * `visibility: visible` is the unambiguous signal — Tippy sets it inline
	 * inside both `show()` and the `updatePosition()` Promise resolution.
	 *
	 * We deliberately do NOT also match `[style*='opacity: 1']`. Tippy's
	 * animation pipeline can briefly leave `opacity: 1` in the inline style
	 * after a hide() (alongside `visibility: hidden`), which previously caused
	 * the menu to claim pointer events while invisible. With the off-screen
	 * default that was harmless after hide, but during the brief window in
	 * show() where visibility/opacity are set BEFORE updatePosition() writes
	 * top/left, matching only on visibility keeps the contract crisp.
	 */
	:global(.bubble-menu[style*='visibility: visible']) {
		pointer-events: auto;
	}

	.bubble-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 36px;
		height: 36px;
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
		line-height: 1;
	}

	.bubble-btn:hover {
		background: var(--bg-hover, rgba(0, 0, 0, 0.06));
	}

	.bubble-btn.active {
		background: var(--accent-tint, rgba(59, 130, 246, 0.12));
		color: var(--accent, #3b82f6);
	}

	.bubble-divider {
		width: 1px;
		height: 20px;
		background: var(--border, #e5e7eb);
		margin: 0 2px;
		flex-shrink: 0;
	}

	.bubble-turn-into {
		position: relative;
		display: inline-flex;
	}

	.bubble-btn--turn-into {
		gap: 3px;
		padding: 0 8px;
		font-size: 12px;
		font-weight: 600;
	}

	.bubble-turn-into__label {
		min-width: 18px;
		text-align: center;
	}

	/*
	 * Anchored to the toolbar (which is `position: fixed`). The bubble menu floats
	 * above the selection, so there is room below for the dropdown to open
	 * downward. It lives inside the toolbar <div>, so the toolbar's
	 * mousedown.preventDefault keeps the editor selection intact while choosing.
	 */
	.bubble-dropdown {
		position: absolute;
		top: calc(100% + 4px);
		left: 0;
		z-index: 1;
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 160px;
		padding: 4px;
		background: var(--bg-elevated, #fff);
		border: 1px solid var(--border, #e5e7eb);
		border-radius: 6px;
		box-shadow:
			0 4px 12px rgba(0, 0, 0, 0.1),
			0 1px 3px rgba(0, 0, 0, 0.08);
	}

	.bubble-dropdown__item {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		min-height: 32px;
		padding: 6px 8px;
		border: none;
		border-radius: 4px;
		background: transparent;
		color: var(--text-primary, #1a1a1a);
		font-family: inherit;
		font-size: 13px;
		text-align: left;
		white-space: nowrap;
		cursor: pointer;
		transition: background 0.1s;
	}

	.bubble-dropdown__item:hover {
		background: var(--bg-hover, rgba(0, 0, 0, 0.06));
	}

	.bubble-dropdown__item.active {
		background: var(--accent-tint, rgba(59, 130, 246, 0.12));
		color: var(--accent, #3b82f6);
	}

	.bubble-dropdown__icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 22px;
		font-size: 11px;
		font-weight: 600;
		opacity: 0.7;
	}

	.bubble-btn--ai {
		font-size: 15px;
		color: var(--accent, #3b82f6);
	}

	.bubble-btn--ai:hover {
		background: var(--accent-tint, rgba(59, 130, 246, 0.12));
	}

	@media (max-width: 767px) {
		.bubble-menu {
			display: none;
		}
	}
</style>
