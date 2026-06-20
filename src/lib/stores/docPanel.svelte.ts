/**
 * Document side-panel state (Svelte 5 runes).
 *
 * The panel is a single right-hand surface with tabs; `view` holds the active
 * tab (or `null` when closed). The AI assistant is just another tab (`'ai'`),
 * so there is no separate open-state and no mutual-exclusion — `aiOpen` is a
 * convenience getter over `view`.
 */
export type PanelView = 'toc' | 'revisions' | 'backlinks' | 'comments' | 'ai';

export class DocPanel {
	readonly tabs: PanelView[] = ['toc', 'revisions', 'backlinks', 'comments', 'ai'];
	view = $state<PanelView | null>(null);

	/** Whether the AI tab is the active panel. */
	get aiOpen(): boolean {
		return this.view === 'ai';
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
		this.view = this.view === view ? null : view;
	}

	/** Toggle the AI tab (Cmd/Ctrl+Shift+K). */
	toggleAi(): void {
		this.toggle('ai');
	}
}
