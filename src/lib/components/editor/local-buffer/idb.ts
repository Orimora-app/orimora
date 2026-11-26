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

export async function appendUpdate(db: IDBDatabase, update: Uint8Array): Promise<void> {
	await request(db.transaction(STORE, 'readwrite').objectStore(STORE).add(update));
}

export async function readUpdates(db: IDBDatabase): Promise<Uint8Array[]> {
	const all = await request(db.transaction(STORE, 'readonly').objectStore(STORE).getAll());
	return all.filter((u): u is Uint8Array => u instanceof Uint8Array);
}

export async function deleteBufferDb(name: string): Promise<void> {
	await request(indexedDB.deleteDatabase(name));
}
