/**
 * Module-level registry that bridges `collaboration-provider.ts`
 * (which dynamically imports y-prosemirror) and `yjs-history.ts`
 * (which needs synchronous access to y-prosemirror's undo/redo helpers
 * inside Tiptap commands).
 *
 * The collaboration provider populates this registry once y-prosemirror
 * is loaded; the YjsHistory extension reads from it at command-call time.
 *
 * Cleared on `clearYjsHistoryHandlers()` when the editor is destroyed
 * to avoid leaking module state across hot reloads.
 */
import type { EditorState, PluginKey } from '@tiptap/pm/state';

export interface YjsHistoryHandlers {
	undo: (state: EditorState) => boolean | unknown;
	redo: (state: EditorState) => boolean | unknown;
	pluginKey: PluginKey;
}

let registered: YjsHistoryHandlers | null = null;

export function registerYjsHistoryHandlers(handlers: YjsHistoryHandlers): void {
	registered = handlers;
}

export function clearYjsHistoryHandlers(): void {
	registered = null;
}

export function getYjsHistoryHandlers(): YjsHistoryHandlers | null {
	return registered;
}
