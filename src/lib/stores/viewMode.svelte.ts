/**
 * Reactive per-document view-mode state (Svelte 5 runes).
 *
 * Wraps the pure helpers in `./viewMode` with localStorage persistence and a
 * `$state` field the editor page binds to. Instantiated per document (not a
 * singleton): the page creates one and re-binds it on client-side navigation.
 *
 * SSR-safe: the constructor seeds a deterministic default from the published
 * flag, and `hydrate()` (browser-only, called in onMount) applies the stored
 * preference *after* hydration — avoiding a markup mismatch at the cost of a
 * possible single-frame toolbar flicker when the stored choice differs.
 */
import { browser } from '$app/environment';
import {
	VIEW_MODE_STORAGE_PREFIX,
	parseStoredViewMode,
	resolveInitialViewMode,
	serializeViewMode,
} from './viewMode';

export class DocViewMode {
	/** `true` = read mode (chrome hidden), `false` = edit mode. */
	readMode = $state<boolean>(false);
	#docId: string;

	constructor(docId: string, published: boolean) {
		this.#docId = docId;
		// SSR-deterministic default; the stored preference is applied in hydrate().
		this.readMode = published;
	}

	/** Apply the persisted preference. Call once in onMount (browser only). */
	hydrate(): void {
		this.readMode = resolveInitialViewMode(this.#readStored(), this.readMode);
	}

	/** Re-bind to a different document (client-side navigation). */
	syncTo(docId: string, published: boolean): void {
		this.#docId = docId;
		this.readMode = resolveInitialViewMode(this.#readStored(), published);
	}

	/** Set read-mode and persist the choice. No-op when unchanged. */
	set(readMode: boolean): void {
		if (readMode === this.readMode) return;
		this.readMode = readMode;
		this.#persist();
	}

	/** Toggle between read and edit mode. */
	toggle(): void {
		this.set(!this.readMode);
	}

	#readStored(): boolean | null {
		if (!browser) return null;
		return parseStoredViewMode(localStorage.getItem(VIEW_MODE_STORAGE_PREFIX + this.#docId));
	}

	#persist(): void {
		if (!browser) return;
		try {
			localStorage.setItem(
				VIEW_MODE_STORAGE_PREFIX + this.#docId,
				serializeViewMode(this.readMode)
			);
		} catch {
			// Storage may be disabled (private mode/quota). Degrade silently — the
			// toggle still works in-session, it just won't persist across navigation.
		}
	}
}
