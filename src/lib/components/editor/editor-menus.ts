/**
 * Option factories for the two floating bubble menus. Extracted from
 * Editor.svelte so the positioning caveats live next to the config they
 * explain — Editor.svelte only binds the DOM elements.
 */
import BubbleMenu from '@tiptap/extension-bubble-menu';
import { findParentNode, type Editor } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';

/** Distinct extension name so both menus can coexist in one editor. */
export const TableBubbleMenu = BubbleMenu.extend({ name: 'tableBubbleMenuExtension' });

export const findTableParent = findParentNode((node) => node.type.name === 'table');

/*
 * `strategy: 'fixed'` keeps the menu's `position` consistent with the
 * parked-off-screen default in EditorBubbleMenu's CSS. Without this, Tippy
 * uses its `absolute` default — meaning the FIRST show() doesn't override our
 * `position: fixed`, but every later updatePosition() sets
 * `position: absolute` inline. Mixing the two can cause subtle layout shifts
 * on a re-show after document switch, plus it changes the meaning of any
 * stale inline top/left value left over from the previous lifecycle.
 */
/**
 * What to tell the formatting menu when the editor switches between reading
 * and editing. The menu only re-evaluates `shouldShow` when the selection or
 * the document changes, and a mode switch changes neither: without this it
 * would stay open in reading mode (and stay hidden after switching back with
 * text still selected).
 */
export function bubbleMenuMetaForMode(
	editable: boolean,
	from: number,
	to: number
): 'show' | 'hide' {
	return editable && from !== to ? 'show' : 'hide';
}

/** Plugin key of the formatting menu (TipTap's default for `BubbleMenu`). */
export const BUBBLE_MENU_PLUGIN_KEY = 'bubbleMenu';

/**
 * Switches the editor between reading and editing.
 *
 * `setEditable()` updates `view.props.editable`, but ProseMirror only rewrites
 * the `contenteditable` DOM attribute when the view next re-renders. Without
 * a transaction that does not happen synchronously: the toolbar disappears
 * while the editor stays focusable and accepts keystrokes until the next
 * user-initiated transaction. Dispatching an empty transaction (kept out of
 * the undo history) forces the view update in the same tick, and its meta
 * tells the formatting menu to re-evaluate (see `bubbleMenuMetaForMode`).
 */
export function setEditorEditable(editor: Editor, editable: boolean): void {
	editor.setEditable(editable);
	const { from, to } = editor.state.selection;
	editor.view.dispatch(
		editor.state.tr
			.setMeta('addToHistory', false)
			.setMeta(BUBBLE_MENU_PLUGIN_KEY, bubbleMenuMetaForMode(editable, from, to))
	);
}

export function bubbleMenuOptions(element: HTMLElement) {
	return {
		element,
		pluginKey: BUBBLE_MENU_PLUGIN_KEY,
		// Reading mode keeps the text selectable, but TipTap commands still run on
		// a non-editable editor, so the formatting menu must not appear there.
		shouldShow: ({
			editor,
			from,
			to,
		}: {
			editor: { isEditable: boolean };
			from: number;
			to: number;
		}) => editor.isEditable && from !== to,
		options: { strategy: 'fixed' as const },
	};
}

/*
 * IMPORTANT: do NOT set `appendTo: () => document.body` here.
 *
 * Tippy/Floating-UI in `appendTo` mode physically MOVES the bound element out
 * of its Svelte parent and into <body>. When the editor remounts (e.g. via
 * the +page.svelte `{#key id-editorMountKey}` block — fires after revision
 * restore, navigation between docs, hot-module reload), Svelte cleanup cannot
 * find the moved element to remove. The new editor mounts a *fresh* element
 * and tippy moves THAT one to body too — leaving the previous one behind as
 * an orphan in the top layer.
 *
 * User-visible symptom: the table bubble appears two (or more!) times
 * stacked, and the duplicates are unclickable because their editor instance
 * was destroyed.
 *
 * Without `appendTo`, the element stays inside the Svelte <EditorTableMenu>,
 * gets unmounted with the wrapper, and tippy still positions it correctly via
 * `position: fixed` from `options.strategy`.
 */
export function tableBubbleMenuOptions(element: HTMLElement) {
	return {
		pluginKey: 'tableBubbleMenu',
		element,
		shouldShow: ({ editor: ed, state }: { editor: Editor; state: EditorState }) => {
			if (!ed.isEditable) return false;
			// Double-check with TipTap's own isActive — findTableParent can
			// return a stale result at selection boundary edge cases.
			if (!ed.isActive('table')) return false;
			return findTableParent(state.selection) !== undefined;
		},
		options: {
			strategy: 'fixed' as const,
			placement: 'top' as const,
			offset: 8,
			flip: true,
		},
	};
}
