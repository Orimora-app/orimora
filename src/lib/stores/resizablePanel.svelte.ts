/**
 * Reactive resizable panel (Svelte 5 runes).
 *
 * Owns the panel width + an in-flight `resizing` flag, restores/persists the
 * width to localStorage, and wires a pointer-drag from a resize handle. Shared
 * by the left app sidebar and the right document panel (P2) — `side` flips the
 * drag direction. Pure geometry lives in `./resizablePanel`.
 */
import { browser } from '$app/environment';
import { parseStoredWidth, resizeWidth, type ResizeSide } from './resizablePanel';

export interface ResizablePanelOptions {
	storageKey: string;
	min: number;
	max: number;
	/** SSR-safe initial width before the stored value is hydrated. */
	initial: number;
	side: ResizeSide;
}

export class ResizablePanel {
	width = $state(0);
	/** True while a pointer-drag resize is in progress (disable transitions). */
	resizing = $state(false);
	#opts: ResizablePanelOptions;

	constructor(opts: ResizablePanelOptions) {
		this.#opts = opts;
		this.width = opts.initial;
	}

	/** Apply the persisted width. Call once in onMount (browser only). */
	hydrate(): void {
		if (!browser) return;
		const w = parseStoredWidth(
			localStorage.getItem(this.#opts.storageKey),
			this.#opts.min,
			this.#opts.max
		);
		if (w !== null) this.width = w;
	}

	/** Begin a pointer-drag resize — wire to the handle's onpointerdown. */
	start(e: PointerEvent): void {
		e.preventDefault();
		const startX = e.clientX;
		const startWidth = this.width;
		this.resizing = true;

		const onMove = (ev: PointerEvent) => {
			this.width = resizeWidth(
				startWidth,
				ev.clientX - startX,
				this.#opts.side,
				this.#opts.min,
				this.#opts.max
			);
		};
		const onUp = () => {
			this.resizing = false;
			try {
				localStorage.setItem(this.#opts.storageKey, String(this.width));
			} catch {
				// Storage disabled (private mode/quota) — degrade silently.
			}
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			document.body.style.cursor = '';
			document.body.style.userSelect = '';
		};

		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		document.body.style.cursor = 'col-resize';
		document.body.style.userSelect = 'none';
	}
}
