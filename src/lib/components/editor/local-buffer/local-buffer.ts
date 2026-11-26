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
 * The buffer is cleared once the server has announced that its database holds
 * everything the buffer holds (`PersistenceTracker`); having merely received
 * it is not enough, a store can fail and be retried.
 */
import * as Y from 'yjs';
import { logger } from '#lib/logger.ts';
import {
	appendUpdates,
	deleteBufferDb,
	openBufferDb,
	readUpdates,
} from '#lib/components/editor/local-buffer/idb.ts';
import {
	BUFFER_TTL_MS,
	BufferRegistry,
	bufferName,
	type BufferEntry,
} from '#lib/components/editor/local-buffer/registry.ts';
import { unsentText } from '#lib/components/editor/local-buffer/unsent-text.ts';

/** The provider, only to tell its (server) updates from local ones. */
export type BufferedProvider = object;

/** What the buffer needs to know about the server's database. */
export interface BufferPersistence {
	/** A local change is not in the server's database yet. */
	readonly hasUnstoredChanges: boolean;
	on(fn: () => void): void;
	off(fn: () => void): void;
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
	persistence: BufferPersistence;
	onConflict(conflict: BufferConflict): void;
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
	} catch (err) {
		// Storage blocked (privacy settings): no index, so no adoption after a crash.
		logger.warn('Local buffer index unavailable', { action: 'open', error: err });
		return new BufferRegistry(null);
	}
}

/** Adds or removes a `beforeunload` listener where there is a window to listen on. */
function listenForUnload(fn: (event: Event) => void, on: boolean): void {
	if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
	if (on) window.addEventListener('beforeunload', fn);
	else window.removeEventListener('beforeunload', fn);
}

/** Yjs holds updates back whose base it lacks, until the base arrives. */
function hasPending(ydoc: Y.Doc): boolean {
	return ydoc.store.pendingStructs !== null || ydoc.store.pendingDs !== null;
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

/**
 * Deletes every buffer in this browser untouched for `BUFFER_TTL_MS`, of any
 * user, that no open tab holds (design v3, §6.5). Runs when the app starts:
 * adoption alone only reaches the buffers of a user who opens that document
 * again (review 3, finding F).
 */
export async function deleteExpiredBuffers(now = Date.now()): Promise<void> {
	if (!localBufferSupported()) return;
	const index = registry();
	for (const entry of index.list()) {
		if (now - entry.touchedAt <= BUFFER_TTL_MS) continue;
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
	/** Updates were written (or queued) since the buffer was last cleared. */
	#holds = false;
	/** Updates typed but not yet written; written in batches (`#flush`). */
	#unwritten: Uint8Array[] = [];
	#flushScheduled = false;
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
		options.persistence.on(buffer.#clearIfStored);
		listenForUnload(buffer.#guardUnload, true);
		await buffer.#adoptOrphans();
		return buffer;
	}

	/**
	 * Whether this tab's buffer holds changes the server has not stored. Set
	 * with the update, not once its write has opened the database: a tab closed
	 * right after a keystroke must keep that keystroke (review 3, finding B).
	 */
	get holdsUnsentChanges(): boolean {
		return this.#holds && this.#options.persistence.hasUnstoredChanges;
	}

	/** Stops buffering. Keeps the buffer if the server has not stored all of it. */
	async dispose(): Promise<void> {
		await this.#stop(!this.holdsUnsentChanges);
	}

	/** Stops buffering and deletes the buffer, stored or not (logout). */
	async discard(): Promise<void> {
		await this.#stop(true);
	}

	async #stop(deleteBuffer: boolean): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		active.delete(this);
		this.#options.ydoc.off('update', this.#onUpdate);
		this.#options.persistence.off(this.#clearIfStored);
		listenForUnload(this.#guardUnload, false);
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
				// tab's own buffer before the orphan is deleted. Updates the server
				// already has change nothing and are simply dropped.
				const pendingBefore = hasPending(ydoc);
				Y.transact(ydoc, () => updates.forEach((u) => Y.applyUpdate(ydoc, u)), this);
				await this.#queue;
				if (!pendingBefore && hasPending(ydoc)) {
					// Part of it builds on changes the server does not have (a restore
					// that kept the generation): Yjs holds that part back, it reaches
					// neither the document nor this tab's buffer. Keep the orphan and
					// offer its text instead of deleting it (review 3, finding I).
					return this.#options.onConflict({
						text: unsentText(updates),
						discard: async () => {
							await ifUnowned(entry.name, () => deleteEntry(entry, this.#index));
						},
					});
				}
				return deleteEntry(entry, this.#index);
			});
		}
	}

	#onUpdate = (update: Uint8Array, origin: unknown): void => {
		// Updates from the server are on the server; everything else is ours.
		if (origin === this.#options.provider) return;
		this.#holds = true;
		this.#unwritten.push(update);
		if (this.#flushScheduled) return;
		this.#flushScheduled = true;
		this.#enqueue(() => this.#flush());
	};

	/**
	 * Writes every update typed since the last write in one transaction. One
	 * transaction per keystroke fell behind fast typing, and a tab closed right
	 * after lost what was still queued (review 3, found by the P8 end-to-end test).
	 */
	async #flush(): Promise<void> {
		try {
			this.#db ??= await openBufferDb(this.#entry.name);
			const batch = this.#unwritten.slice();
			await appendUpdates(this.#db, batch);
			this.#unwritten.splice(0, batch.length);
			this.#index.touch({ ...this.#entry, touchedAt: Date.now() });
		} finally {
			this.#flushScheduled = false;
		}
		// Typed while this batch was written: the next batch.
		if (this.#unwritten.length > 0 && !this.#flushScheduled) {
			this.#flushScheduled = true;
			this.#enqueue(() => this.#flush());
		}
	}

	/** Asks before the tab closes while typed updates are not on disk yet. */
	#guardUnload = (event: Event): void => {
		if (this.#unwritten.length > 0) event.preventDefault();
	};

	#clearIfStored = (): void => {
		const { persistence } = this.#options;
		if (this.#disposed || !this.#holds || persistence.hasUnstoredChanges) return;
		this.#enqueue(async () => {
			// Re-checked in the queue: an update written meanwhile may not be stored.
			if (!this.#holds || persistence.hasUnstoredChanges) return;
			this.#db?.close();
			this.#db = null;
			this.#holds = false;
			// Stored, so nothing still waiting to be written is needed either.
			this.#unwritten = [];
			await deleteEntry(this.#entry, this.#index);
		});
	};

	#enqueue(task: () => Promise<void>): void {
		// One write at a time; a failed write must not stop the ones after it.
		this.#queue = this.#queue.then(task).catch((err: unknown) => {
			logger.warn('Local buffer operation failed', { error: err });
		});
	}
}
