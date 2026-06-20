/**
 * Document side-panel state (Svelte 5 runes).
 *
 * Holds which tab is open (`view`), whether the AI panel is open (`aiOpen`), and
 * the desktop mutual-exclusion — the side panel and AI panel share the right
 * edge today, so opening one closes the other on wide viewports.
 *
 * Centralizing these is the groundwork for making AI a fifth tab (audit plan
 * E4 / P3), at which point `aiOpen` folds into `view` and the mutual-exclusion
 * disappears.
 */
export type PanelView = 'toc' | 'revisions' | 'backlinks' | 'comments';

export class DocPanel {
	readonly tabs: PanelView[] = ['toc', 'revisions', 'backlinks', 'comments'];
	view = $state<PanelView | null>(null);
	aiOpen = $state(false);

	/** Open a side-panel tab. On desktop, close the AI panel to avoid overlap. */
	open(view: PanelView): void {
		this.view = view;
		if (DocPanel.#isDesktop()) this.aiOpen = false;
	}

	close(): void {
		this.view = null;
	}

	/** Toggle the AI panel. On desktop, close the side panel to avoid overlap. */
	toggleAi(): void {
		this.aiOpen = !this.aiOpen;
		if (this.aiOpen && DocPanel.#isDesktop()) this.view = null;
	}

	static #isDesktop(): boolean {
		return typeof window !== 'undefined' && window.innerWidth >= 1024;
	}
}
