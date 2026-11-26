/**
 * Index of the local buffers in this browser, kept in `localStorage` so every
 * tab sees it. IndexedDB can list databases only in recent browsers, and its
 * entries carry no age; this index carries both.
 *
 * One key per buffer, not one shared list: a tab writes only its own buffer's
 * key (an adopting tab removes an orphan's key under that buffer's lock), so
 * two tabs never overwrite each other's entries (review 3, finding E).
 */
import { logger } from '#lib/logger.ts';

/** Unused buffers older than this are deleted (design v3, §6.5). */
export const BUFFER_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const KEY_PREFIX = 'orimora:local-buffer:';
const PREFIX = 'orimora-buffer';

export interface BufferEntry {
	name: string;
	userId: string;
	documentId: string;
	generation: string;
	touchedAt: number;
}

/** One buffer per tab: user, document and generation in the name, plus the tab. */
export function bufferName(p: {
	userId: string;
	documentId: string;
	generation: string;
	tabId: string;
}): string {
	return `${PREFIX}:${p.userId}:${p.documentId}:${p.generation}:${p.tabId}`;
}

export type IndexStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** Logged once per page: a full or blocked storage would otherwise log every keystroke. */
let reported = false;

function reportStorageFailure(action: string, err: unknown): void {
	if (reported) return;
	reported = true;
	// The buffer still works; it just cannot be adopted after a crash, nor
	// found at logout. Nothing the user can act on here.
	logger.warn('Local buffer index unavailable', { action, error: err });
}

export class BufferRegistry {
	#storage: IndexStorage | null;

	constructor(storage: IndexStorage | null) {
		this.#storage = storage;
	}

	list(): BufferEntry[] {
		const storage = this.#storage;
		if (!storage) return [];
		try {
			const entries: BufferEntry[] = [];
			for (let i = 0; i < storage.length; i++) {
				const key = storage.key(i);
				if (!key?.startsWith(KEY_PREFIX)) continue;
				const entry = parseEntry(storage.getItem(key));
				if (entry && KEY_PREFIX + entry.name === key) entries.push(entry);
			}
			return entries;
		} catch (err) {
			reportStorageFailure('list', err);
			return [];
		}
	}

	touch(entry: BufferEntry): void {
		try {
			this.#storage?.setItem(KEY_PREFIX + entry.name, JSON.stringify(entry));
		} catch (err) {
			reportStorageFailure('touch', err);
		}
	}

	remove(name: string): void {
		try {
			this.#storage?.removeItem(KEY_PREFIX + name);
		} catch (err) {
			reportStorageFailure('remove', err);
		}
	}

	forUser(userId: string): BufferEntry[] {
		return this.list().filter((e) => e.userId === userId);
	}

	forDocument(userId: string, documentId: string): BufferEntry[] {
		return this.forUser(userId).filter((e) => e.documentId === documentId);
	}
}

function parseEntry(raw: string | null): BufferEntry | null {
	if (!raw) return null;
	try {
		const value: unknown = JSON.parse(raw);
		return isEntry(value) ? value : null;
	} catch {
		return null; // Not ours or damaged: skipped like a foreign key.
	}
}

function isEntry(value: unknown): value is BufferEntry {
	const e = value as Partial<BufferEntry> | null;
	return (
		typeof e?.name === 'string' &&
		e.name.startsWith(`${PREFIX}:`) &&
		typeof e.userId === 'string' &&
		typeof e.documentId === 'string' &&
		typeof e.generation === 'string' &&
		typeof e.touchedAt === 'number'
	);
}
