/**
 * The save state the editor shows: "saving" while this editor's changes are not
 * all in the server's database, "saved" for a moment once they are (design v3;
 * review 2, finding 3). The body reaches the server only over the collaboration
 * connection, so the HTTP save says nothing about it, and the provider's
 * "unsynced changes" only say the server *received* a change.
 */
import { untrack } from 'svelte';

/** Where the state comes from: the connection's `PersistenceTracker`. */
export interface SaveStateSource {
	readonly saving: boolean;
	on(fn: () => void): void;
	off(fn: () => void): void;
}

/** How long "saved" stays visible after the last change was stored. */
export const SAVED_VISIBLE_MS = 2000;

export class CollabSyncStatus {
	#saving = $state(false);
	#justSaved = $state(false);
	/** Unsent changes are kept on this device (the local buffer runs). */
	keptOnDevice = $state(false);
	#savedTimer: ReturnType<typeof setTimeout> | null = null;

	/** True while this editor's changes are not all stored. */
	get hasUnsyncedChanges(): boolean {
		return this.#saving;
	}

	/** True for a moment after the last pending change was stored. */
	get justSaved(): boolean {
		return this.#justSaved;
	}

	/**
	 * Follows `source` until the returned cleanup runs. Use from an `$effect`:
	 * the first read runs untracked, so the effect depends on the source only,
	 * not on the state it updates (otherwise every change would restart the
	 * effect and its cleanup would cancel the "saved" timer, review 2, finding 1).
	 */
	watch(source: SaveStateSource | null): () => void {
		if (!source) {
			untrack(() => (this.#saving = false));
			return () => {};
		}
		const update = () => {
			const saving = source.saving;
			if (this.#saving && !saving) this.#showSaved();
			if (saving) this.#justSaved = false;
			this.#saving = saving;
		};
		untrack(update);
		source.on(update);
		return () => {
			source.off(update);
			if (this.#savedTimer) clearTimeout(this.#savedTimer);
			// The page keeps one status across documents: the next one is not
			// buffered until its own buffer runs (review 3, finding L).
			this.keptOnDevice = false;
		};
	}

	/** `beforeunload` guard: warn when closing would lose changes. */
	guardUnload(event: BeforeUnloadEvent): void {
		if (this.#saving && !this.keptOnDevice) event.preventDefault();
	}

	#showSaved(): void {
		this.#justSaved = true;
		if (this.#savedTimer) clearTimeout(this.#savedTimer);
		this.#savedTimer = setTimeout(() => (this.#justSaved = false), SAVED_VISIBLE_MS);
	}
}
