/**
 * Local buffer for changes the collaboration server has not stored yet
 * (design v3, §6; `audit/2026-11-26-editor-yjs-design-v3.md`).
 *
 * Not an offline mode: a document is editable only after its first sync with
 * the server, and the buffer opens only then. It protects what was typed
 * against a crashed or closed tab until the server has it.
 *
 * Deliberate departures from the design's use of `y-indexeddb`, both for
 * decision E4 (keep only what is not on the server yet):
 *   - Only the updates typed in this tab are stored, never the document.
 *     `y-indexeddb` writes the whole document state when it opens.
 *   - One buffer per tab, held under an exclusive Web Lock for the tab's life.
 *     A tab only ever deletes its own buffer, so it cannot delete what another
 *     open tab still needs; a buffer whose lock is free belongs to a closed or
 *     crashed tab and is adopted by the next tab that opens the document.
 *
 * The buffer is cleared once the server has confirmed every change and nothing
 * was typed for longer than the server's longest store delay, so the server
 * has stored it, not just received it.
 */
import * as Y from 'yjs';
import { logger } from '#lib/logger.ts';
import { appendUpdate, deleteBufferDb, openBufferDb, readUpdates } from './idb';
import { BUFFER_TTL_MS, BufferRegistry, bufferName, type BufferEntry } from './registry';
import { unsentText } from './unsent-text';

/** Over the server's maximum store debounce (10 s). */
export const QUIET_BEFORE_CLEAR_MS = 15_000;

/** What the buffer needs from the Hocuspocus provider. */
export interface BufferedProvider {
	readonly hasUnsyncedChanges: boolean;
	on(event: 'unsyncedChanges', fn: () => void): void;
	off(event: 'unsyncedChanges', fn: () => void): void;
}

/** Unsent typing from a buffer that no longer fits the document (decision E5). */
export interface BufferConflict {
	text: string;
	discard(): Promise<void>;
}

export interface LocalBufferOptions {
	userId: string;
	documentId: string;
	generation: string;
	ydoc: Y.Doc;
	provider: BufferedProvider;
	onConflict(conflict: BufferConflict): void;
	/** Quiet time before clearing; {@link QUIET_BEFORE_CLEAR_MS} unless a test shortens it. */
	quietMs?: number;
}

/** Whether this browser can keep a buffer: IndexedDB, Web Locks and storage. */
export function localBufferSupported(): boolean {
	return (
		typeof indexedDB !== 'undefined' &&
		typeof navigator !== 'undefined' &&
		typeof navigator.locks?.request === 'function'
	);
}

function registry(): BufferRegistry {
	try {
		return new BufferRegistry(window.localStorage);
	} catch {
		return new BufferRegistry(null); // Storage blocked: no index, no adoption.
	}
}

/** Runs `fn` only if no tab holds `name`'s lock, i.e. its owner is gone. */
function ifUnowned<T>(name: string, fn: () => Promise<T>): Promise<T | null> {
	return navigator.locks.request(name, { mode: 'exclusive', ifAvailable: true }, (lock) =>
		lock ? fn() : null
	);
}

async function deleteEntry(entry: BufferEntry, index: BufferRegistry): Promise<void> {
	await deleteBufferDb(entry.name);
	index.remove(entry.name);
}

async function readEntry(name: string): Promise<Uint8Array[]> {
	const db = await openBufferDb(name);
	try {
		return await readUpdates(db);
	} finally {
		db.close();
	}
}

/** Deletes the unowned buffers of `userId` for `documentId` (access denied). */
export async function deleteBuffers(userId: string, documentId: string): Promise<void> {
	if (!localBufferSupported()) return;
	const index = registry();
	for (const entry of index.forDocument(userId, documentId)) {
		await ifUnowned(entry.name, () => deleteEntry(entry, index));
	}
}

/** Buffers running in this tab; logout must reach them too (they hold their locks). */
const active = new Set<LocalBuffer>();

/** Whether this browser holds changes that never reached the server: in this tab or left by others. */
export async function hasUnsentChangesOnDevice(): Promise<boolean> {
	if (!localBufferSupported()) return false;
	if ([...active].some((buffer) => buffer.holdsUnsentChanges)) return true;
	for (const entry of registry().list()) {
		const unsent = await ifUnowned(
			entry.name,
			async () => (await readEntry(entry.name)).length > 0
		);
		if (unsent) return true;
	}
	return false;
}

/**
 * Deletes every buffer in this browser no open tab holds (logout). Not only the
 * signing-out user's: another account's buffer can only be left here by a
 * logout that should have deleted it, and a shared device is the case to cover.
 */
export async function deleteAllBuffersOnDevice(): Promise<void> {
	if (!localBufferSupported()) return;
	// This tab's own buffers first: they hold their locks, so the loop below
	// would skip them, and a logout form unloads the page without the editor's
	// teardown ever running.
	await Promise.all([...active].map((buffer) => buffer.discard()));
	const index = registry();
	for (const entry of index.list()) await ifUnowned(entry.name, () => deleteEntry(entry, index));
}

export class LocalBuffer {
	#options: LocalBufferOptions;
	#index = registry();
	#entry: BufferEntry;
	#db: IDBDatabase | null = null;
	#queue: Promise<void> = Promise.resolve();
	#releaseLock: () => void = () => {};
	#clearTimer: ReturnType<typeof setTimeout> | null = null;
	#lastLocalAt = 0;
	#disposed = false;

	private constructor(options: LocalBufferOptions) {
		this.#options = options;
		this.#entry = {
			name: bufferName({ ...options, tabId: crypto.randomUUID() }),
			userId: options.userId,
			documentId: options.documentId,
			generation: options.generation,
			touchedAt: Date.now(),
		};
	}

	/** Adopts what closed tabs left, then buffers this tab. Call after the first sync. */
	static async start(options: LocalBufferOptions): Promise<LocalBuffer> {
		const buffer = new LocalBuffer(options);
		await buffer.#holdLock();
		active.add(buffer);
		// Listen first: adopted updates must land in this tab's buffer before the
		// orphan they came from is deleted.
		options.ydoc.on('update', buffer.#onUpdate);
		options.provider.on('unsyncedChanges', buffer.#scheduleClear);
		await buffer.#adoptOrphans();
		return buffer;
	}

	/** Whether this tab's buffer holds changes the server may not have stored. */
	get holdsUnsentChanges(): boolean {
		return this.#options.provider.hasUnsyncedChanges || this.#db !== null;
	}

	/**
	 * Stops buffering. Keeps the buffer unless the server confirmed everything and
	 * has had time to store it; a kept buffer is adopted by the next tab.
	 */
	async dispose(): Promise<void> {
		const keep =
			this.#options.provider.hasUnsyncedChanges ||
			Date.now() - this.#lastLocalAt < this.#quietMs;
		await this.#stop(!keep);
	}

	/** Stops buffering and deletes the buffer, sent or not (logout). */
	async discard(): Promise<void> {
		await this.#stop(true);
	}

	async #stop(deleteBuffer: boolean): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		active.delete(this);
		this.#options.ydoc.off('update', this.#onUpdate);
		this.#options.provider.off('unsyncedChanges', this.#scheduleClear);
		if (this.#clearTimer) clearTimeout(this.#clearTimer);
		this.#enqueue(async () => {
			this.#db?.close();
			this.#db = null;
			if (deleteBuffer) await deleteEntry(this.#entry, this.#index);
		});
		await this.#queue;
		this.#releaseLock();
	}

	#holdLock(): Promise<void> {
		return new Promise((acquired) => {
			void navigator.locks.request(
				this.#entry.name,
				{ mode: 'exclusive' },
				() =>
					new Promise<void>((release) => {
						this.#releaseLock = release;
						acquired();
					})
			);
		});
	}

	async #adoptOrphans(): Promise<void> {
		const { userId, documentId, generation, ydoc } = this.#options;
		const now = Date.now();
		for (const entry of this.#index.forUser(userId)) {
			if (entry.name === this.#entry.name) continue;
			const sameDocument = entry.documentId === documentId;
			const expired = now - entry.touchedAt > BUFFER_TTL_MS;
			if (!sameDocument && !expired) continue;
			await ifUnowned(entry.name, async () => {
				if (!sameDocument || expired) return deleteEntry(entry, this.#index);
				const updates = await readEntry(entry.name);
				if (entry.generation !== generation) {
					if (updates.length === 0) return deleteEntry(entry, this.#index);
					return this.#options.onConflict({
						text: unsentText(updates),
						discard: async () => {
							await ifUnowned(entry.name, () => deleteEntry(entry, this.#index));
						},
					});
				}
				// Applied as local updates: they reach the server and land in this
				// tab's own buffer before the orphan is deleted.
				Y.transact(ydoc, () => updates.forEach((u) => Y.applyUpdate(ydoc, u)), this);
				await this.#queue;
				return deleteEntry(entry, this.#index);
			});
		}
	}

	#onUpdate = (update: Uint8Array, origin: unknown): void => {
		// Updates from the server are on the server; everything else is ours.
		if (origin === this.#options.provider) return;
		this.#lastLocalAt = Date.now();
		this.#enqueue(async () => {
			this.#db ??= await openBufferDb(this.#entry.name);
			await appendUpdate(this.#db, update);
			this.#index.touch({ ...this.#entry, touchedAt: Date.now() });
		});
		this.#scheduleClear();
	};

	#scheduleClear = (): void => {
		if (this.#clearTimer) clearTimeout(this.#clearTimer);
		if (this.#options.provider.hasUnsyncedChanges || !this.#db) return;
		const wait = Math.max(0, this.#lastLocalAt + this.#quietMs - Date.now());
		this.#clearTimer = setTimeout(() => {
			if (this.#options.provider.hasUnsyncedChanges || this.#disposed) return;
			if (Date.now() - this.#lastLocalAt < this.#quietMs) return this.#scheduleClear();
			this.#enqueue(async () => {
				this.#db?.close();
				this.#db = null;
				await deleteEntry(this.#entry, this.#index);
			});
		}, wait);
	};

	get #quietMs(): number {
		return this.#options.quietMs ?? QUIET_BEFORE_CLEAR_MS;
	}

	#enqueue(task: () => Promise<void>): void {
		// One write at a time; a failed write must not stop the ones after it.
		this.#queue = this.#queue.then(task).catch((err: unknown) => {
			logger.warn('Local buffer operation failed', { error: err });
		});
	}
}
