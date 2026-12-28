/**
 * Tiptap bridge that exposes the Yjs undo manager as the standard
 * `editor.commands.undo()` / `editor.commands.redo()` commands AND binds the
 * undo/redo keyboard shortcuts in collab mode.
 *
 * Why this exists:
 *   We register `y-prosemirror`'s `yUndoPlugin` directly in
 *   `collaboration-provider.ts` (low-level, custom cursor/selection
 *   builders). Contrary to what this header used to claim, `yUndoPlugin`
 *   ships NO keymap at all (verified in the package: `key`/`state`/`view`
 *   only) — and StarterKit's history is disabled in collab mode
 *   (`undoRedo: isCollab ? false : undefined`). So without the shortcuts
 *   below, Cmd+Z was bound to NOTHING in collaborative documents (beta
 *   feedback 2026-08-13); only the toolbar buttons worked.
 *
 * This extension therefore provides:
 *   - `undo` / `redo` commands forwarded to the y-prosemirror helpers
 *     (which dispatch against the Yjs undo manager).
 *   - `canUndo` / `canRedo` semantics for `editor.can()` probing (Tiptap
 *     calls the command with a no-op `dispatch`; we only inspect manager
 *     state in that case) so toolbar buttons disable correctly.
 *   - A stop for Tiptap's own dispatch: the y-prosemirror helper applies the
 *     undo through the sync plugin, which dispatches on the view at once.
 *     The transaction Tiptap prepared for the command is then based on a
 *     state that no longer exists, and dispatching it throws "Applying a
 *     mismatched transaction". `preventDispatch` tells Tiptap to drop it.
 *   - The same key bindings TipTap's own UndoRedo extension registers
 *     (Mod-z / Shift-Mod-z / Mod-y, plus the Cyrillic-layout `я` variants).
 *
 * Loaded only when `collaboration: true` is passed to
 * `buildEditorExtensions`. In solo mode StarterKit's built-in history
 * extension provides commands and shortcuts; this extension's handlers
 * return false while the registry is empty, so nothing double-fires.
 */
import { Extension } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';
import { getYjsHistoryHandlers } from './yjs-history-registry';

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		yjsHistory: {
			undo: () => ReturnType;
			redo: () => ReturnType;
		};
	}
}

function readManager(
	state: EditorState
): { canUndo: () => boolean; canRedo: () => boolean } | null {
	const reg = getYjsHistoryHandlers();
	if (!reg) return null;
	const pluginState = reg.pluginKey.getState(state) as
		{ undoManager?: { canUndo: () => boolean; canRedo: () => boolean } } | null | undefined;
	return pluginState?.undoManager ?? null;
}

export const YjsHistory = Extension.create({
	name: 'yjsHistory',

	addCommands() {
		return {
			undo:
				() =>
				({ state, tr, dispatch }) => {
					const reg = getYjsHistoryHandlers();
					if (!reg) return false;
					const um = readManager(state);
					if (!um || !um.canUndo()) return false;
					// `dispatch` is undefined when Tiptap is probing via `editor.can()`.
					// Only perform the undo when actually committing.
					if (dispatch) {
						tr.setMeta('preventDispatch', true);
						reg.undo(state);
					}
					return true;
				},
			redo:
				() =>
				({ state, tr, dispatch }) => {
					const reg = getYjsHistoryHandlers();
					if (!reg) return false;
					const um = readManager(state);
					if (!um || !um.canRedo()) return false;
					if (dispatch) {
						tr.setMeta('preventDispatch', true);
						reg.redo(state);
					}
					return true;
				},
		};
	},

	addKeyboardShortcuts() {
		// Mirror TipTap's UndoRedo bindings exactly (incl. Cyrillic layout).
		// Handlers return false when the Yjs registry is empty (solo mode /
		// pre-connect), letting other keymaps take over instead of swallowing.
		return {
			'Mod-z': () => this.editor.commands.undo(),
			'Shift-Mod-z': () => this.editor.commands.redo(),
			'Mod-y': () => this.editor.commands.redo(),
			'Mod-я': () => this.editor.commands.undo(),
			'Shift-Mod-я': () => this.editor.commands.redo(),
		};
	},
});
