/**
 * Document save manager (Svelte 5 runes).
 *
 * Owns the debounced title/content persistence, the in-flight sequence guard
 * (so a slow save can't clear newer pending content), the pagehide sendBeacon
 * fallback, and the Cmd/Ctrl+S force-save. Instantiated per document; the page
 * re-binds it on navigation via `reset(documentId)`.
 *
 * Emoji is a discrete optimistic save and stays in the page; the title/emoji
 * `$state` the inputs bind to also stay in the page — this class only owns the
 * debounced body/title write path and the pending-content buffer.
 */
import { browser } from '$app/environment';
import { invalidate } from '$app/navigation';
import { showGamificationToasts } from '$lib/utils/api';
import { debounce, type Debounced } from '$lib/utils/debounce';

const TITLE_DEBOUNCE_MS = 500;
const CONTENT_DEBOUNCE_MS = 1000;

export interface PendingContent {
	content: object;
	text: string;
}

export class DocumentSave {
	/** Latest unsaved editor content; read by the page (saving indicator, reading
	 * time). Cleared once the matching save response lands. */
	pendingContent = $state<PendingContent | null>(null);

	#documentId: string;
	// Monotonic counter: lets a save response check "am I still the latest?"
	// without comparing $state proxies to raw values.
	#seq = 0;
	// The document id travels WITH each queued save. The debounce outlives a
	// navigation, so a save that read the id when it fired would write document
	// A's body (or title) into whichever document is open by then.
	#queueTitle: Debounced<(documentId: string, title: string) => void>;
	#queueContent: Debounced<
		(documentId: string, content: object, text: string, seq: number) => void
	>;

	constructor(documentId: string) {
		this.#documentId = documentId;
		this.#queueTitle = debounce((id: string, title: string) => {
			void this.#saveTitle(id, title);
		}, TITLE_DEBOUNCE_MS);
		this.#queueContent = debounce((id: string, content: object, text: string, seq: number) => {
			void this.#saveContent(id, content, text, seq);
		}, CONTENT_DEBOUNCE_MS);
	}

	/**
	 * Re-bind to another document (on navigation). Saves still waiting in the
	 * debounce are sent now, to the document they were queued for.
	 */
	reset(documentId: string): void {
		this.#queueTitle.flush();
		this.#queueContent.flush();
		this.#documentId = documentId;
		this.pendingContent = null;
	}

	/** Debounced title save (from the title input). */
	queueTitle(title: string): void {
		this.#queueTitle(this.#documentId, title);
	}

	/** Buffer + debounced content save (from the editor's onUpdate). */
	queueContent(content: object, text: string): void {
		const seq = ++this.#seq;
		this.pendingContent = { content, text };
		this.#queueContent(this.#documentId, content, text, seq);
	}

	/** Immediately persist title + any pending content (Cmd/Ctrl+S). */
	forceSave(title: string): void {
		void this.#saveTitle(this.#documentId, title);
		if (this.pendingContent) {
			const seq = ++this.#seq;
			void this.#saveContent(
				this.#documentId,
				this.pendingContent.content,
				this.pendingContent.text,
				seq
			);
		}
	}

	/** Fire-and-forget save via sendBeacon for pagehide/visibilitychange. */
	sendBeacon(): void {
		if (!this.pendingContent || !browser) return;
		const payload = JSON.stringify({
			id: this.#documentId,
			content: this.pendingContent.content,
			text: this.pendingContent.text,
		});
		navigator.sendBeacon(
			'/api/documents.update',
			new Blob([payload], { type: 'application/json' })
		);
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

	async #saveContent(
		documentId: string,
		content: object,
		text: string,
		seq: number
	): Promise<void> {
		try {
			const res = await fetch('/api/documents.update', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: documentId, content, text }),
			});
			if (res.ok) {
				const json = await res.json();
				showGamificationToasts(json, { quiet: true });
				// Only clear the buffer if no newer update has arrived since.
				if (this.#seq === seq) {
					this.pendingContent = null;
				}
			}
		} catch (err) {
			if (!(err instanceof Error)) throw err;
		}
	}
}
