<script lang="ts">
	import { findParentNode } from '@tiptap/core';
	import type { Editor } from '@tiptap/core';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		editor: Editor | null;
		el?: HTMLDivElement;
	}

	let { editor, el = $bindable() }: Props = $props();

	const findTableParent = findParentNode((node) => node.type.name === 'table');

	/**
	 * Prevents the editor from blurring when the user clicks a toolbar button.
	 *
	 * WHY mousedown, NOT pointerdown:
	 * The W3C Pointer Events spec mandates that preventing pointerdown's default
	 * also cancels the subsequent mousedown / mouseup / click events.
	 * Chrome deviates from the spec and still fires click on <button> elements,
	 * but Safari follows it strictly — so onpointerdown.preventDefault() on the
	 * wrapper div silently swallows every button's onclick in Safari.
	 *
	 * mousedown.preventDefault() keeps ProseMirror's selection intact (focus
	 * stays in the editor) without cancelling the click chain. Each button
	 * already calls .focus() in its TipTap command chain, so focus is restored
	 * immediately after the action runs even if the editor briefly blurs.
	 */
	function toolbarMouseDown(e: MouseEvent): void {
		e.preventDefault();
	}

	function deleteTableAtSelection() {
		if (!editor) return;
		if (editor.chain().focus().deleteTable().run()) return;
		editor
			.chain()
			.focus()
			.command(({ tr, dispatch, state }) => {
				const found = findTableParent(state.selection);
				if (!found) return false;
				if (dispatch) {
					const from = found.start;
					const to = found.start + found.node.nodeSize;
					dispatch(tr.delete(from, to).scrollIntoView());
				}
				return true;
			})
			.run();
	}
</script>

<div
	bind:this={el}
	class="table-floating-menu"
	role="toolbar"
	tabindex="-1"
	aria-label={m.editor_table_aria()}
	onmousedown={toolbarMouseDown}
>
	<button
		type="button"
		class="table-floating-menu__btn"
		onclick={() => editor?.chain().focus().addRowBefore().run()}
		title={m.editor_table_row_above()}
		aria-label={m.editor_table_add_row_above()}
	>
		↑ +
	</button>
	<button
		type="button"
		class="table-floating-menu__btn"
		onclick={() => editor?.chain().focus().addRowAfter().run()}
		title={m.editor_table_row_below()}
		aria-label={m.editor_table_add_row_below()}
	>
		+ ↓
	</button>
	<button
		type="button"
		class="table-floating-menu__btn"
		onclick={() => editor?.chain().focus().deleteRow().run()}
		title={m.editor_table_delete_row()}
		aria-label={m.editor_table_delete_row()}
	>
		{m.editor_table_btn_delete_row()}
	</button>
	<span class="table-floating-menu__sep" aria-hidden="true"></span>
	<button
		type="button"
		class="table-floating-menu__btn"
		onclick={() => editor?.chain().focus().addColumnBefore().run()}
		title={m.editor_table_column_left()}
		aria-label={m.editor_table_add_col_before()}
	>
		← +
	</button>
	<button
		type="button"
		class="table-floating-menu__btn"
		onclick={() => editor?.chain().focus().addColumnAfter().run()}
		title={m.editor_table_column_right()}
		aria-label={m.editor_table_add_col_after()}
	>
		+ →
	</button>
	<button
		type="button"
		class="table-floating-menu__btn"
		onclick={() => editor?.chain().focus().deleteColumn().run()}
		title={m.editor_table_delete_column()}
		aria-label={m.editor_table_delete_column()}
	>
		{m.editor_table_btn_delete_col()}
	</button>
	<span class="table-floating-menu__sep" aria-hidden="true"></span>
	<button
		type="button"
		class="table-floating-menu__btn"
		onclick={() => editor?.chain().focus().toggleHeaderRow().run()}
		title={m.editor_table_toggle_header()}
		aria-label={m.editor_table_toggle_header()}
	>
		{m.editor_table_abbr_header()}
	</button>
	<button
		type="button"
		class="table-floating-menu__btn"
		onclick={() => editor?.chain().focus().mergeCells().run()}
		title={m.editor_table_merge_cells()}
		aria-label={m.editor_table_merge_cells()}
	>
		{m.editor_table_merge()}
	</button>
	<button
		type="button"
		class="table-floating-menu__btn"
		onclick={() => editor?.chain().focus().splitCell().run()}
		title={m.editor_table_split_cell()}
		aria-label={m.editor_table_split_cell()}
	>
		{m.editor_table_split()}
	</button>
	<span class="table-floating-menu__sep" aria-hidden="true"></span>
	<button
		type="button"
		class="table-floating-menu__btn table-floating-menu__btn--danger"
		onclick={() => deleteTableAtSelection()}
		title={m.editor_table_delete_table()}
		aria-label={m.editor_table_delete_table()}
	>
		{m.editor_table_btn_delete_table()}
	</button>
</div>

<style>
	.table-floating-menu {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
		max-width: min(100vw - 24px, 520px);
		padding: 6px 8px;
		background: var(--bg-elevated, #fff);
		border: 1px solid var(--border, #e5e7eb);
		border-radius: 8px;
		box-shadow:
			0 6px 20px rgba(0, 0, 0, 0.12),
			0 2px 6px rgba(0, 0, 0, 0.08);
		/*
		 * Park the menu OFF-SCREEN by default. Tippy/Floating-UI overwrites
		 * top/left/position via inline styles once a table cell is selected.
		 * Until then, even a stray `pointer-events: auto` (which our previous
		 * `[style*='opacity: 1']` selector could trigger during Tippy's
		 * animation pipeline) cannot intercept clicks meant for the editor
		 * underneath. (Same fix as the sibling .bubble-menu — applied here
		 * after the user reported clicking the editor body did nothing on a
		 * fresh document mount; the table menu div was sitting at the
		 * top-left of the editor wrapper at `position: absolute; top: 0;
		 * left: 0` with stale `visibility: visible` from a previous selection,
		 * silently absorbing the click.)
		 */
		visibility: hidden;
		pointer-events: none;
		position: fixed;
		top: -9999px;
		left: -9999px;
		z-index: 50;
		touch-action: manipulation;
	}

	/* Tippy shows the element by writing `visibility: visible` inline.
	   Re-enable pointer-events ONLY on that explicit signal.
	   We do NOT also match `opacity: 1` (unlike the bubble-menu sibling) because
	   Tippy's animation pipeline can write `opacity: 1` while `visibility` is
	   still hidden — at `position: absolute; top: 0; left: 0` the menu would
	   then become a large invisible click-trap covering the toolbar / editor
	   top-area. `visibility: visible` is the unambiguous "menu is shown" signal. */
	:global(.table-floating-menu[style*='visibility: visible']) {
		pointer-events: auto;
	}

	.table-floating-menu__btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		/* WCAG 2.5.5 / project responsive rule: ≥ 44×44 px touch target on every
		   surface (not just Mobile). The previous Desktop-override (32×32 px)
		   violated the rule and made the buttons hard to hit on touchpads. */
		min-width: var(--touch-target);
		min-height: var(--touch-target);
		padding: 0 10px;
		border: none;
		border-radius: 6px;
		background: transparent;
		color: var(--text-primary, #1a1a1a);
		font-size: 12px;
		font-family: inherit;
		cursor: pointer;
		transition: background 0.1s;
		line-height: 1;
	}

	.table-floating-menu__btn:hover {
		background: var(--bg-hover, rgba(0, 0, 0, 0.06));
	}

	.table-floating-menu__btn:focus-visible {
		outline: 2px solid var(--accent, #3b82f6);
		outline-offset: 2px;
	}

	.table-floating-menu__btn--danger:hover {
		background: rgba(220, 38, 38, 0.1);
		color: var(--color-danger, #b91c1c);
	}

	.table-floating-menu__sep {
		width: 1px;
		height: 22px;
		background: var(--border, #e5e7eb);
		margin: 0 2px;
		flex-shrink: 0;
	}

	/* No size override per breakpoint anymore — 44×44 is the floor everywhere
	   to keep the toolbar safely tap-able on every device. */
</style>
