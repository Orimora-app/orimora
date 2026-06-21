/**
 * Document side-panel state (Svelte 5 runes).
 *
 * The panel is a single right-hand surface with tabs; `view` holds the active
 * tab (or `null` when closed). The AI assistant is just another tab (`'ai'`),
 * so there is no separate open-state and no mutual-exclusion — `aiOpen` is a
 * convenience getter over `view`.
 *
 * Tab list, the PanelView type and the persistence-hydration logic live in the
 * pure `./docPanel` module (unit-tested); this file is the runes glue.
 */
import { PANEL_VIEWS, type PanelView } from './docPanel';
export type { PanelView } from './docPanel';

export class DocPanel {
	readonly tabs: readonly PanelView[] = PANEL_VIEWS;
	#view = $state<PanelView | null>(null);
	/** Last opened tab, so the meta-bar toggle can reopen where the user left off. */
	#lastView: PanelView = 'toc';

	get view(): PanelView | null {
		return this.#view;
	}
	set view(next: PanelView | null) {
		this.#view = next;
		if (next) this.#lastView = next;
	}

	/** Whether the AI tab is the active panel. */
	get aiOpen(): boolean {
		return this.#view === 'ai';
	}

	/** Set the active tab without side effects — for restoring a persisted value. */
	hydrate(view: PanelView | null): void {
		this.view = view;
	}

	/** Open a panel tab. */
	open(view: PanelView): void {
		this.view = view;
	}

	close(): void {
		this.view = null;
	}

	/** Toggle a tab: open it, or close the panel if it is already active. */
	toggle(view: PanelView): void {
		this.view = this.#view === view ? null : view;
	}

	/** Toggle the AI tab (Cmd/Ctrl+Shift+K). */
	toggleAi(): void {
		this.toggle('ai');
	}

	/** Open the panel at the last-used tab, or close it if already open. */
	toggleOpen(): void {
		this.view = this.#view ? null : this.#lastView;
	}
}
