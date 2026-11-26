/**
 * Document title save manager (Svelte 5 runes).
 *
 * Owns the debounced title persistence and the Cmd/Ctrl+S force-save.
 * Instantiated per document; the page re-binds it on navigation via
 * `reset(documentId)`.
 *
 * The body is not saved here: it reaches the server only over the
 * collaboration connection, which commits it (design v3,
 * `audit/2026-11-26-editor-yjs-design-v3.md`). Emoji is a discrete optimistic
 * save and stays in the page.
 */
import { invalidate } from '$app/navigation';
import { showGamificationToasts } from '#lib/utils/api.ts';
import { debounce, type Debounced } from '#lib/utils/debounce.ts';

const TITLE_DEBOUNCE_MS = 500;

export class DocumentSave {
	#documentId: string;
	// The document id travels WITH each queued save. The debounce outlives a
	// navigation, so a save that read the id when it fired would write document
	// A's title into whichever document is open by then.
	#queueTitle: Debounced<(documentId: string, title: string) => void>;

	constructor(documentId: string) {
		this.#documentId = documentId;
		this.#queueTitle = debounce((id: string, title: string) => {
			void this.#saveTitle(id, title);
		}, TITLE_DEBOUNCE_MS);
	}

	/**
	 * Re-bind to another document (on navigation). A title save still waiting in
	 * the debounce is sent now, to the document it was queued for.
	 */
	reset(documentId: string): void {
		this.#queueTitle.flush();
		this.#documentId = documentId;
	}

	/** Debounced title save (from the title input). */
	queueTitle(title: string): void {
		this.#queueTitle(this.#documentId, title);
	}

	/** Immediately persist the title (Cmd/Ctrl+S). */
	forceSave(title: string): void {
		void this.#saveTitle(this.#documentId, title);
	}

	async #saveTitle(documentId: string, title: string): Promise<void> {
		try {
			const res = await fetch('/api/documents.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: documentId, title }),
			});
			if (res.ok) {
				const json = await res.json();
				showGamificationToasts(json, { quiet: true });
			}
			await invalidate('app:collections');
		} catch (err) {
			if (!(err instanceof Error)) throw err;
		}
	}
}
