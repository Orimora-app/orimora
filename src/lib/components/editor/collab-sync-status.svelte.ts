/**
 * Whether the editor holds changes the collaboration server has not confirmed
 * yet. This is what "saving" means now: the body reaches the server only over
 * the collaboration connection (design v3), so the HTTP save no longer says
 * anything about it.
 */

/** The part of the Hocuspocus provider this needs. */
export interface UnsyncedChangesSource {
	hasUnsyncedChanges?: boolean;
	on: (event: string, fn: () => void) => void;
	off: (event: string, fn: () => void) => void;
}

/** How long "saved" stays visible after the last change was confirmed. */
export const SAVED_VISIBLE_MS = 2000;

export class CollabSyncStatus {
	#unsynced = $state(false);
	#justSaved = $state(false);
	/** Unsent changes are kept on this device (the local buffer runs). */
	keptOnDevice = $state(false);
	#savedTimer: ReturnType<typeof setTimeout> | null = null;

	/** True while changes are on their way to the server or waiting to be sent. */
	get hasUnsyncedChanges(): boolean {
		return this.#unsynced;
	}

	/** True for a moment after the server confirmed the last pending change. */
	get justSaved(): boolean {
		return this.#justSaved;
	}

	/** Follows `source` until the returned cleanup runs. Use from an `$effect`. */
	watch(source: UnsyncedChangesSource | null): () => void {
		if (!source) {
			this.#unsynced = false;
			return () => {};
		}
		const update = () => {
			const unsynced = source.hasUnsyncedChanges ?? false;
			if (this.#unsynced && !unsynced) this.#showSaved();
			if (unsynced) this.#justSaved = false;
			this.#unsynced = unsynced;
		};
		update();
		source.on('unsyncedChanges', update);
		return () => {
			source.off('unsyncedChanges', update);
			if (this.#savedTimer) clearTimeout(this.#savedTimer);
		};
	}

	/** `beforeunload` guard: warn when closing would lose changes. */
	guardUnload(event: BeforeUnloadEvent): void {
		if (this.#unsynced && !this.keptOnDevice) event.preventDefault();
	}

	#showSaved(): void {
		this.#justSaved = true;
		if (this.#savedTimer) clearTimeout(this.#savedTimer);
		this.#savedTimer = setTimeout(() => (this.#justSaved = false), SAVED_VISIBLE_MS);
	}
}
