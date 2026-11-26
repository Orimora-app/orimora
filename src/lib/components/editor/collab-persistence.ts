/**
 * What of this editor's document the server has stored in its database
 * (design v3; review 2, finding 3).
 *
 * The provider's "unsynced changes" only say the server has *received* an
 * update. It stores a few seconds later, and longer when a store has to be
 * retried. The server announces each successful store as a Yjs state vector;
 * a change is safe once that vector covers it. The save indicator, the local
 * buffer and the logout check all ask this tracker, not the provider.
 */
import * as Y from 'yjs';

/** What the tracker needs from the Hocuspocus provider. */
export interface PersistenceProvider {
	readonly hasUnsyncedChanges: boolean;
	on(event: 'unsyncedChanges', fn: () => void): void;
	off(event: 'unsyncedChanges', fn: () => void): void;
}

export type StateVector = Map<number, number>;

/** Decodes the server's base64 state vector. */
export function decodeStoredVector(base64: string): StateVector {
	const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
	return Y.decodeStateVector(bytes);
}

/**
 * How far `update` reaches, per client: the end clock of its structs. Not
 * `Y.encodeStateVectorFromUpdate`, which is empty for an update that does not
 * start at clock 0, i.e. for every change but a client's first.
 */
export function reachOf(update: Uint8Array): StateVector {
	const reach: StateVector = new Map();
	for (const struct of Y.decodeUpdate(update).structs) {
		const end = struct.id.clock + struct.length;
		if ((reach.get(struct.id.client) ?? 0) < end) reach.set(struct.id.client, end);
	}
	return reach;
}

/** Every client clock in `vector` is reached by `stored`. */
export function covers(stored: StateVector, vector: StateVector): boolean {
	for (const [client, clock] of vector) if ((stored.get(client) ?? 0) < clock) return false;
	return true;
}

export class PersistenceTracker {
	#ydoc: Y.Doc;
	#provider: PersistenceProvider;
	#stored: StateVector = new Map();
	#listeners = new Set<() => void>();

	constructor(ydoc: Y.Doc, provider: PersistenceProvider) {
		this.#ydoc = ydoc;
		this.#provider = provider;
		provider.on('unsyncedChanges', this.#emit);
		ydoc.on('update', this.#emit);
	}

	/** Records a store the server announced; vectors only grow. */
	markStored(vector: StateVector): void {
		for (const [client, clock] of vector) {
			if ((this.#stored.get(client) ?? 0) < clock) this.#stored.set(client, clock);
		}
		this.#emit();
	}

	/** Whether everything in `vector` is in the server's database. */
	isStored(vector: StateVector): boolean {
		return covers(this.#stored, vector);
	}

	/** True while this editor's own changes are not all in the database. */
	get saving(): boolean {
		if (this.#provider.hasUnsyncedChanges) return true;
		const own = Y.decodeStateVector(Y.encodeStateVector(this.#ydoc)).get(this.#ydoc.clientID);
		return own !== undefined && !this.isStored(new Map([[this.#ydoc.clientID, own]]));
	}

	on(fn: () => void): void {
		this.#listeners.add(fn);
	}

	off(fn: () => void): void {
		this.#listeners.delete(fn);
	}

	destroy(): void {
		this.#provider.off('unsyncedChanges', this.#emit);
		this.#ydoc.off('update', this.#emit);
		this.#listeners.clear();
	}

	#emit = (): void => {
		for (const fn of this.#listeners) fn();
	};
}
