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

export class CollabSyncStatus {
	#unsynced = $state(false);

	/** True while changes are on their way to the server or waiting to be sent. */
	get hasUnsyncedChanges(): boolean {
		return this.#unsynced;
	}

	/** Follows `source` until the returned cleanup runs. Use from an `$effect`. */
	watch(source: UnsyncedChangesSource | null): () => void {
		if (!source) {
			this.#unsynced = false;
			return () => {};
		}
		const update = () => {
			this.#unsynced = source.hasUnsyncedChanges ?? false;
		};
		update();
		source.on('unsyncedChanges', update);
		return () => source.off('unsyncedChanges', update);
	}
}
