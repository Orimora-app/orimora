/**
 * Decides when a collaborative editor may take input.
 *
 * The body of a collaborative document lives in its Yjs state. What is typed
 * before the first sync is replaced when the synced state arrives, and what is
 * typed without a connection at all never reaches the server. So the editor
 * stays read-only until the first sync, and for good when collaboration could
 * not be set up or the server refused the connection.
 */

/** After this long without a first sync the editor says why it is read-only. */
export const COLLAB_SLOW_AFTER_MS = 10_000;

type Phase = 'local' | 'connecting' | 'synced' | 'failed' | 'denied';

export class CollabGate {
	#phase = $state<Phase>('local');
	#slow = $state(false);
	#timer: ReturnType<typeof setTimeout> | null = null;

	/** The document is collaborative: lock until {@link synced}. */
	start(): void {
		this.#phase = 'connecting';
		this.#timer = setTimeout(() => {
			if (this.#phase === 'connecting') this.#slow = true;
		}, COLLAB_SLOW_AFTER_MS);
	}

	/** First successful sync: the Y.Doc now is the document. */
	synced(): void {
		if (this.#phase !== 'connecting') return;
		this.#phase = 'synced';
		this.#end();
	}

	/** Collaboration could not be set up (import or WebSocket bootstrap). Final. */
	failed(): void {
		this.#phase = 'failed';
		this.#end();
	}

	/** The server refused the connection. Final. */
	denied(): void {
		this.#phase = 'denied';
		this.#end();
	}

	/** Call when the editor is destroyed. */
	dispose(): void {
		this.#end();
	}

	/** Whether the editor takes input, given what the page allows. */
	canEdit(editable: boolean): boolean {
		return editable && (this.#phase === 'local' || this.#phase === 'synced');
	}

	/** True while a collaborative document is not open for input. */
	get locked(): boolean {
		return this.#phase !== 'local' && this.#phase !== 'synced';
	}

	/** True once the editor is read-only for good: setup failed or the server refused. */
	get closed(): boolean {
		return this.#phase === 'failed' || this.#phase === 'denied';
	}

	/** What to tell the user. A refusal is reported by the connection banner. */
	get notice(): 'slow' | 'failed' | null {
		if (this.#phase === 'failed') return 'failed';
		return this.#phase === 'connecting' && this.#slow ? 'slow' : null;
	}

	#end(): void {
		this.#slow = false;
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = null;
	}
}
