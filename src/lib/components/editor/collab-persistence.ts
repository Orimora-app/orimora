/**
 * What of this editor's document the server has stored in its database
 * (design v3; review 2, finding 3; review 3, finding A).
 *
 * The provider's "unsynced changes" only say the server has *received* an
 * update. It stores a few seconds later, and longer when a store has to be
 * retried. The server announces each successful store as a Yjs snapshot
 * (state vector and delete set); a local change is safe once that snapshot
 * contains it. A state vector alone is not enough: a change that only deletes
 * creates no new structs and would count as stored at once.
 *
 * The save indicator, the local buffer and the logout check all ask this
 * tracker, not the provider.
 */
import * as Y from 'yjs';

/** What the tracker needs from the Hocuspocus provider. */
export interface PersistenceProvider {
	readonly hasUnsyncedChanges: boolean;
	on(event: 'unsyncedChanges', fn: () => void): void;
	off(event: 'unsyncedChanges', fn: () => void): void;
}

/** Decodes the server's base64 snapshot. */
export function decodeStoredSnapshot(base64: string): Y.Snapshot {
	const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
	return Y.decodeSnapshot(bytes);
}

/**
 * Local updates kept unmerged up to this count; beyond it they are merged into
 * one, so a long offline session does not keep every keystroke separately.
 */
const MERGE_AT = 64;

export class PersistenceTracker {
	#ydoc: Y.Doc;
	#provider: PersistenceProvider;
	#stored: Y.Snapshot | null = null;
	/** Local updates the announced snapshots do not contain yet. */
	#unstored: Uint8Array[] = [];
	#listeners = new Set<() => void>();

	constructor(ydoc: Y.Doc, provider: PersistenceProvider) {
		this.#ydoc = ydoc;
		this.#provider = provider;
		provider.on('unsyncedChanges', this.#emit);
		ydoc.on('update', this.#onUpdate);
	}

	/** Records a store the server announced; what is stored only grows. */
	markStored(snapshot: Y.Snapshot): void {
		this.#stored = this.#stored ? union(this.#stored, snapshot) : snapshot;
		const stored = this.#stored;
		this.#unstored = this.#unstored.filter((u) => !Y.snapshotContainsUpdate(stored, u));
		this.#emit();
	}

	/** Whether a change made in this editor is not in the database yet. */
	get hasUnstoredChanges(): boolean {
		return this.#unstored.length > 0;
	}

	/** True while this editor's own changes are not all in the database. */
	get saving(): boolean {
		return this.#provider.hasUnsyncedChanges || this.hasUnstoredChanges;
	}

	on(fn: () => void): void {
		this.#listeners.add(fn);
	}

	off(fn: () => void): void {
		this.#listeners.delete(fn);
	}

	destroy(): void {
		this.#provider.off('unsyncedChanges', this.#emit);
		this.#ydoc.off('update', this.#onUpdate);
		this.#listeners.clear();
	}

	#onUpdate = (update: Uint8Array, origin: unknown): void => {
		// Updates from the server are on the server; everything else is local
		// (typing, undo, updates a local buffer adopted).
		if (origin !== this.#provider) {
			this.#unstored.push(update);
			if (this.#unstored.length > MERGE_AT) this.#unstored = [Y.mergeUpdates(this.#unstored)];
		}
		this.#emit();
	};

	#emit = (): void => {
		for (const fn of this.#listeners) fn();
	};
}

/** Both snapshots together: the larger clock per client, all deletions. */
function union(a: Y.Snapshot, b: Y.Snapshot): Y.Snapshot {
	const sv = new Map(a.sv);
	for (const [client, clock] of b.sv) if ((sv.get(client) ?? 0) < clock) sv.set(client, clock);
	return Y.createSnapshot(Y.mergeDeleteSets([a.ds, b.ds]), sv);
}
