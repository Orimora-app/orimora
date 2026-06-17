/**
 * Tiptap bridge that exposes the Yjs undo manager as the standard
 * `editor.commands.undo()` / `editor.commands.redo()` commands.
 *
 * Why this exists:
 *   We register `y-prosemirror`'s `yUndoPlugin` directly in
 *   `collaboration-provider.ts` (low-level, custom cursor/selection
 *   builders). That gives us keyboard shortcuts (Mod-Z / Mod-Y) but it
 *   does NOT register Tiptap commands — meaning toolbar buttons wired
 *   to `editor.chain().undo().run()` would be no-ops in collab mode.
 *
 * This extension closes that gap by:
 *   - Forwarding `undo` / `redo` commands to the y-prosemirror helpers
 *     (which dispatch a transaction against the Yjs undo manager).
 *   - Reporting `canUndo` / `canRedo` so the buttons can disable
 *     themselves correctly (Tiptap's `editor.can().undo()` calls the
 *     command with a no-op `dispatch`; our implementation respects
 *     that contract and only inspects the manager state in that case).
 *
 * Loaded only when `collaboration: true` is passed to
 * `buildEditorExtensions`. In solo mode StarterKit's built-in history
 * extension already provides these commands.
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
		| { undoManager?: { canUndo: () => boolean; canRedo: () => boolean } }
		| null
		| undefined;
	return pluginState?.undoManager ?? null;
}

export const YjsHistory = Extension.create({
	name: 'yjsHistory',

	addCommands() {
		return {
			undo:
				() =>
				({ state, dispatch }) => {
					const reg = getYjsHistoryHandlers();
					if (!reg) return false;
					const um = readManager(state);
					if (!um || !um.canUndo()) return false;
					// `dispatch` is undefined when Tiptap is probing via `editor.can()`.
					// Only perform the undo when actually committing.
					if (dispatch) reg.undo(state);
					return true;
				},
			redo:
				() =>
				({ state, dispatch }) => {
					const reg = getYjsHistoryHandlers();
					if (!reg) return false;
					const um = readManager(state);
					if (!um || !um.canRedo()) return false;
					if (dispatch) reg.redo(state);
					return true;
				},
		};
	},
});
