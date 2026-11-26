import type { Plugin } from '@tiptap/pm/state';
import { registerYjsHistoryHandlers } from './yjs-history-registry';
import {
	parseCollabAwardMessage,
	parseCollabGenerationMessage,
	parseCollabStoredMessage,
} from '#lib/shared/collab-messages.ts';
import {
	PersistenceTracker,
	decodeStoredSnapshot,
	type PersistenceProvider,
} from './collab-persistence';
import { logger } from '#lib/logger.ts';
import {
	LocalBuffer,
	deleteBuffers,
	localBufferSupported,
	type BufferConflict,
} from './local-buffer/local-buffer';

/** How long to wait for the server's generation before editing unbuffered. */
const GENERATION_WAIT_MS = 10_000;
import { showGamificationToasts } from '#lib/utils/api.ts';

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
	on: (event: string, fn: (data?: unknown) => void) => void;
	off: (event: string, fn: (data?: unknown) => void) => void;
	/** Stops the websocket AND the automatic retry loop (`shouldConnect = false`). */
	disconnect: () => void;
	destroy: () => void;
}

/**
 * The server rejected the collab connection in `onAuthenticate` (no read
 * access on the document). Terminal for this connection — `whenSynced`
 * rejects with this error after the retry loop has been stopped.
 */
export class CollabAccessDeniedError extends Error {
	constructor(reason: string) {
		super(reason || 'Collaboration access denied');
		this.name = 'CollabAccessDeniedError';
	}
}

interface YDoc {
	getXmlFragment: (name: string) => unknown;
	destroy: () => void;
}

export interface CollaborationConnection {
	provider: CollabProvider;
	ydoc: YDoc;
	plugins: Plugin[];
	/** What of this document the server has stored; drives the save indicator. */
	persistence: PersistenceTracker;
	/**
	 * Starts the local buffer for changes the server has not stored yet (design
	 * v3, §6). Call after the first sync. Resolves `false` where the browser
	 * cannot buffer or the server sent no generation; editing works regardless.
	 */
	startLocalBuffer: (onConflict: (conflict: BufferConflict) => void) => Promise<boolean>;
	/**
	 * Resolves after the FIRST successful sync with the server — only then is
	 * the Y.Doc the authoritative document state. Callers MUST NOT register
	 * `plugins` before this resolves: `ySyncPlugin` replaces the visible editor
	 * content with the Y.Doc, and before sync that Y.Doc is EMPTY (OC-3, the
	 * "text flashes then disappears" bug). Rejects with
	 * `CollabAccessDeniedError` when the server refuses the connection — the
	 * retry loop is already stopped at that point (OC-4).
	 */
	whenSynced: Promise<void>;
	/**
	 * Resolves if the server refuses the connection after the first sync (access
	 * revoked while the document was open; it rejects the reconnect). The retry
	 * loop is stopped and the local copies are gone by then (review 3, finding H).
	 */
	deniedAfterSync: Promise<CollabAccessDeniedError>;
	destroy: () => void;
}

export interface ConnectOptions {
	documentId: string;
	collabUrl: string;
	user: CollaborationUser;
	/** Owner of the local buffer; without it the editor runs unbuffered. */
	userId?: string;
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
 * Drives the editor-facing collaboration lifecycle around
 * {@link createCollaborationConnection}:
 *
 *   - `onConnection` — provider object exists (wire the status banner NOW so
 *     it can show connecting/denied states).
 *   - `onSynced` — first successful server sync. Only at this point may the
 *     caller register the Yjs plugins: earlier, ySyncPlugin would replace the
 *     visible content with a still-empty Y.Doc (OC-3).
 *   - `onDenied` — terminal auth rejection; the retry loop is already stopped
 *     (OC-4). Caller should freeze editing.
 *   - `onError` — setup failure (dynamic import, WS bootstrap). Caller should
 *     freeze editing: edits made without the connection never reach the Yjs
 *     state. AbortError is swallowed (editor destroyed during startup).
 */
export function startCollaboration(
	opts: ConnectOptions,
	hooks: {
		onConnection: (conn: CollaborationConnection) => void;
		onSynced: (conn: CollaborationConnection) => void;
		onDenied: (err: CollabAccessDeniedError) => void;
		onError: (err: unknown) => void;
		/**
		 * The local buffer is running (`true`) or not (`false`). May come after
		 * the editor was torn down: ignore it then, so it does not overwrite the
		 * state of the editor that replaced it (review 3, finding L).
		 */
		onLocalBuffer?: (active: boolean) => void;
		/** Unsent typing from a buffer that no longer fits the document (E5). */
		onBufferConflict?: (conflict: BufferConflict) => void;
	}
): void {
	createCollaborationConnection(opts)
		.then((conn) => {
			hooks.onConnection(conn);
			conn.whenSynced
				.then(() => {
					hooks.onSynced(conn);
					void conn.deniedAfterSync.then((err) => {
						// The buffer is gone with the access (review 3, finding H).
						hooks.onLocalBuffer?.(false);
						hooks.onDenied(err);
					});
					void conn
						.startLocalBuffer((c) => hooks.onBufferConflict?.(c))
						.then((active) => hooks.onLocalBuffer?.(active));
				})
				.catch((err: unknown) => {
					// whenSynced rejects exclusively with CollabAccessDeniedError.
					if (!(err instanceof CollabAccessDeniedError)) return;
					hooks.onDenied(err);
					// No access any more: what this browser kept for the document goes.
					if (opts.userId) void deleteBuffers(opts.userId, opts.documentId);
				});
		})
		.catch((err: unknown) => {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			hooks.onError(err);
		});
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

	let resolveGeneration: (generation: string) => void = () => {};
	const generation = new Promise<string>((resolve) => (resolveGeneration = resolve));
	let localBuffer: LocalBuffer | null = null;
	let destroyed = false;
	let denied = false;
	const persistence = new PersistenceTracker(ydoc, provider as unknown as PersistenceProvider);

	// OC-3/OC-4: expose the initial-sync barrier and make an auth rejection
	// terminal. Listeners are attached synchronously after construction, before
	// the websocket can have produced either event — no race.
	const whenSynced = new Promise<void>((resolve, reject) => {
		const cleanup = () => {
			provider.off('synced', onSynced);
			provider.off('authenticationFailed', onAuthFailed);
		};
		function onSynced() {
			cleanup();
			provider.on('authenticationFailed', onDeniedAfterSync);
			resolve();
		}
		function onAuthFailed(data: { reason?: string }) {
			cleanup();
			// Without this the provider retries every second, hammering the
			// server with doomed auth attempts (observed live as a warn-log storm).
			provider.disconnect();
			reject(new CollabAccessDeniedError(data?.reason ?? ''));
		}
		provider.on('synced', onSynced);
		provider.on('authenticationFailed', onAuthFailed);
	});
	// The caller may destroy the editor before ever awaiting — never surface an
	// unhandled rejection for the terminal-denial case.
	whenSynced.catch(() => {});

	let resolveDeniedAfterSync: (err: CollabAccessDeniedError) => void = () => {};
	const deniedAfterSync = new Promise<CollabAccessDeniedError>(
		(resolve) => (resolveDeniedAfterSync = resolve)
	);
	function onDeniedAfterSync(data: { reason?: string }) {
		provider.off('authenticationFailed', onDeniedAfterSync);
		denied = true;
		// As at the first connect: no retry storm against a refusing server.
		provider.disconnect();
		// No access any more: what this browser kept for the document goes, this
		// tab's running buffer included (it holds its lock, `deleteBuffers` skips it).
		void dropLocalCopies();
		resolveDeniedAfterSync(new CollabAccessDeniedError(data?.reason ?? ''));
	}
	async function dropLocalCopies(): Promise<void> {
		try {
			await localBuffer?.discard();
			localBuffer = null;
			if (opts.userId) await deleteBuffers(opts.userId, documentId);
		} catch (err) {
			logger.warn('Could not delete the local copies after access was denied', {
				error: err,
			});
		}
	}

	// The server credits edits when it stores them, not in an HTTP response, and
	// tells the author's editor what they earned over this connection.
	provider.on('stateless', (data?: unknown) => {
		const award = parseCollabAwardMessage(
			(data as { payload?: string } | undefined)?.payload ?? ''
		);
		if (award) showGamificationToasts({ ok: true, meta: award.meta }, { quiet: true });
		const payload = (data as { payload?: string } | undefined)?.payload ?? '';
		const announced = parseCollabGenerationMessage(payload);
		if (announced) {
			resolveGeneration(announced.generation);
			markStored(announced.snapshot);
		}
		const stored = parseCollabStoredMessage(payload);
		if (stored) markStored(stored.snapshot);
	});

	function markStored(base64: string): void {
		try {
			persistence.markStored(decodeStoredSnapshot(base64));
		} catch (err) {
			// Unreadable: nothing counts as stored, the local copy stays.
			logger.warn('Could not read a store confirmation', { error: err });
		}
	}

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
		plugins,
		whenSynced,
		deniedAfterSync,
		persistence,
		async startLocalBuffer(onConflict) {
			const generationOrNull = await Promise.race([
				generation,
				new Promise<null>((resolve) => setTimeout(() => resolve(null), GENERATION_WAIT_MS)),
			]);
			if (!opts.userId || !generationOrNull || !localBufferSupported() || destroyed) {
				return false;
			}
			try {
				const started = await LocalBuffer.start({
					userId: opts.userId,
					documentId,
					generation: generationOrNull,
					ydoc,
					provider,
					persistence,
					onConflict,
				});
				// The editor may have gone while the buffer was starting (waiting for
				// its lock, adopting orphans): stop it at once instead of leaking it.
				if (destroyed) {
					await started.dispose();
					return false;
				}
				// Access was revoked meanwhile: nothing of the document may stay here.
				if (denied) {
					await started.discard();
					return false;
				}
				localBuffer = started;
				return true;
			} catch (err) {
				logger.warn('Local buffer could not start; editing without it', { error: err });
				return false;
			}
		},
		destroy() {
			destroyed = true;
			// Before the provider goes: the buffer decides from its unsynced count.
			void localBuffer?.dispose().finally(() => persistence.destroy());
			if (!localBuffer) persistence.destroy();
			provider.destroy();
			ydoc.destroy();
		},
	};
}
