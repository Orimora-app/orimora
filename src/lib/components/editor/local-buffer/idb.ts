/** The few IndexedDB operations a local buffer needs, as promises. */

const STORE = 'updates';

function request<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

export function openBufferDb(name: string): Promise<IDBDatabase> {
	const req = indexedDB.open(name, 1);
	req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
	return request(req);
}

/** Resolves once the transaction is committed: a request's success comes before that. */
function committed(tx: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
		tx.onabort = () =>
			reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'));
	});
}

/**
 * Appends `updates` in one transaction and resolves once they are on disk. The
 * buffer exists for a crash; an update counts as kept only when its
 * transaction committed (review 3, finding N).
 */
export async function appendUpdates(db: IDBDatabase, updates: Uint8Array[]): Promise<void> {
	const tx = db.transaction(STORE, 'readwrite');
	const done = committed(tx);
	const store = tx.objectStore(STORE);
	for (const update of updates) store.add(update);
	await done;
}

export async function readUpdates(db: IDBDatabase): Promise<Uint8Array[]> {
	const all = await request(db.transaction(STORE, 'readonly').objectStore(STORE).getAll());
	return all.filter((u): u is Uint8Array => u instanceof Uint8Array);
}

export async function deleteBufferDb(name: string): Promise<void> {
	await request(indexedDB.deleteDatabase(name));
}
