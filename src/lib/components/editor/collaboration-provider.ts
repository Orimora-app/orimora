import type { Plugin } from '@tiptap/pm/state';
import { registerYjsHistoryHandlers } from './yjs-history-registry';

export interface CollaborationUser {
	name: string;
	color: string;
}

interface Awareness {
	clientID: number;
	setLocalStateField: (key: string, value: unknown) => void;
	getStates: () => Map<number, Record<string, unknown>>;
	on: (event: string, fn: () => void) => void;
	off: (event: string, fn: () => void) => void;
}

/** Structural types matching HocuspocusProvider's consumed API surface. Avoids importing the class at type-level to prevent SSR breakage. */
interface CollabProvider {
	status: string;
	awareness?: Awareness | null;
	on: (event: string, fn: (data: { status: string }) => void) => void;
	off: (event: string, fn: (data: { status: string }) => void) => void;
	destroy: () => void;
}

interface YDoc {
	getXmlFragment: (name: string) => unknown;
	destroy: () => void;
}

export interface CollaborationConnection {
	provider: CollabProvider;
	ydoc: YDoc;
	indexedDb: null;
	plugins: Plugin[];
	destroy: () => void;
}

export interface ConnectOptions {
	documentId: string;
	collabUrl: string;
	user: CollaborationUser;
	/** Pass an AbortSignal to cancel the connection attempt before the WebSocket is created. */
	signal?: AbortSignal;
}

/**
 * Custom selection renderer for collaborative multi-user selection.
 * y-prosemirror's default sets `background-color: ${user.color}70` as an
 * inline style — for some palette colors that comes out too dark/saturated.
 * Instead we return a CSS class with a `--user-color` variable, so the color
 * mixing can be controlled entirely from the stylesheet.
 */
function orimoraSelectionBuilder(user: { color?: string }): Record<string, string> {
	return {
		class: 'orimora-collab-selection',
		style: `--user-color: ${user.color ?? '#6b7280'}`,
	};
}

/**
 * Custom cursor renderer for collaborative multi-caret. Replaces
 * y-prosemirror's default (a bold caret + a permanent full-color label) with
 * a more subtle scheme:
 *
 *   - Caret = thin line in `user.color`.
 *   - Name chip = small, to the side (top right of the caret), with a
 *     light background (color-mix 15 %) and a dark foreground in the
 *     same hue. Appears briefly on move / on hover and is otherwise
 *     unobtrusive (see CSS in editor-theme).
 *   - `--user-color` as a custom property: all color variations are
 *     derived in the stylesheet via `color-mix`, instead of sending
 *     several values per user over awareness.
 *
 * Important: y-prosemirror only accepts 6-digit hex values for
 * `user.color`, which is why the palette is emitted centrally as hex in
 * `userIdToColor()` (server).
 */
function orimoraCursorBuilder(user: { name?: string; color?: string }): HTMLElement {
	const color = user.color ?? '#666666';
	const name = user.name ?? 'Anonymous';

	const cursor = document.createElement('span');
	cursor.classList.add('orimora-collab-cursor');
	cursor.style.setProperty('--user-color', color);
	cursor.setAttribute('aria-hidden', 'true');

	// y-prosemirror expects the caret element to produce a block/inline layout
	// in which the decoration can be positioned. Two word joiners keep the
	// span "visible" to the renderer without inserting glyphs — analogous to
	// the default builder.
	cursor.appendChild(document.createTextNode('\u2060'));

	const chip = document.createElement('span');
	chip.classList.add('orimora-collab-cursor__chip');
	chip.textContent = name;
	cursor.appendChild(chip);

	cursor.appendChild(document.createTextNode('\u2060'));

	return cursor;
}

/**
 * Creates a full collaboration stack: Yjs doc, Hocuspocus provider,
 * optional IndexedDB persistence, and ProseMirror plugins.
 *
 * All heavy imports are dynamic to prevent SSR breakage.
 * Must only be called in the browser (onMount).
 *
 * If `opts.signal` is already aborted when the dynamic imports finish,
 * the function throws an AbortError without opening a WebSocket — this
 * prevents the "WebSocket closed before connection established" console
 * warning that occurs when the editor is destroyed during startup.
 */
export async function createCollaborationConnection(
	opts: ConnectOptions
): Promise<CollaborationConnection> {
	const { documentId, collabUrl, user, signal } = opts;

	const [
		{ HocuspocusProvider },
		Y,
		{ ySyncPlugin, yCursorPlugin, yUndoPlugin, undo: yUndo, redo: yRedo, yUndoPluginKey },
	] = await Promise.all([import('@hocuspocus/provider'), import('yjs'), import('y-prosemirror')]);

	// Wire the toolbar's undo/redo buttons (via YjsHistory extension) to the
	// y-prosemirror helpers. Done once on first connect; subsequent connects
	// overwrite with the same module references.
	registerYjsHistoryHandlers({
		undo: yUndo,
		redo: yRedo,
		pluginKey: yUndoPluginKey,
	});

	// If the editor was destroyed while we were waiting for dynamic imports,
	// bail out now — before the WebSocket is ever opened.
	if (signal?.aborted) {
		throw new DOMException('Collaboration connection aborted', 'AbortError');
	}

	const ydoc = new Y.Doc();
	const yXmlFragment = ydoc.getXmlFragment('prosemirror');

	const provider = new HocuspocusProvider({
		url: collabUrl,
		name: documentId,
		document: ydoc,
		token: 'cookie-auth',
	});

	provider.awareness?.setLocalStateField('user', {
		name: user.name,
		color: user.color,
	});

	const plugins: Plugin[] = [
		ySyncPlugin(yXmlFragment),
		yCursorPlugin(provider.awareness!, {
			cursorBuilder: orimoraCursorBuilder,
			selectionBuilder: orimoraSelectionBuilder,
		}),
		yUndoPlugin(),
	];

	return {
		provider: provider as unknown as CollabProvider,
		ydoc: ydoc as unknown as YDoc,
		indexedDb: null,
		plugins,
		destroy() {
			provider.destroy();
			ydoc.destroy();
		},
	};
}
