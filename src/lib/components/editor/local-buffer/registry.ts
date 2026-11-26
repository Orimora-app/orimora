/**
 * Index of the local buffers in this browser, kept in `localStorage` so every
 * tab sees it. IndexedDB can list databases only in recent browsers, and its
 * entries carry no age; this index carries both.
 */

/** Unused buffers older than this are deleted (design v3, §6.5). */
export const BUFFER_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const KEY = 'orimora:local-buffers';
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

type IndexStorage = Pick<Storage, 'getItem' | 'setItem'>;

export class BufferRegistry {
	#storage: IndexStorage | null;

	constructor(storage: IndexStorage | null) {
		this.#storage = storage;
	}

	list(): BufferEntry[] {
		try {
			const raw = this.#storage?.getItem(KEY);
			const parsed: unknown = raw ? JSON.parse(raw) : [];
			return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
		} catch {
			return []; // Unreadable or blocked storage: no index, nothing to adopt.
		}
	}

	touch(entry: BufferEntry): void {
		this.#write([...this.list().filter((e) => e.name !== entry.name), entry]);
	}

	remove(name: string): void {
		this.#write(this.list().filter((e) => e.name !== name));
	}

	forUser(userId: string): BufferEntry[] {
		return this.list().filter((e) => e.userId === userId);
	}

	forDocument(userId: string, documentId: string): BufferEntry[] {
		return this.forUser(userId).filter((e) => e.documentId === documentId);
	}

	#write(entries: BufferEntry[]): void {
		try {
			this.#storage?.setItem(KEY, JSON.stringify(entries));
		} catch {
			// Storage full or blocked: the buffer still works, it just cannot be
			// adopted after a crash. Nothing to report to the user here.
			return;
		}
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
