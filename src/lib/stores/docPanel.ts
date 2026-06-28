/**
 * Pure types + logic for the document side-panel (no runes).
 *
 * The reactive store lives in `docPanel.svelte.ts`; the tab list, the view type
 * and the persistence-hydration decision live here so they stay unit-testable.
 */

export const PANEL_VIEWS = ['toc', 'revisions', 'history', 'backlinks', 'comments', 'ai'] as const;
export type PanelView = (typeof PANEL_VIEWS)[number];

/** Narrows an unknown (e.g. a JSON preference value) to a valid PanelView. */
export function isPanelView(value: unknown): value is PanelView {
	return typeof value === 'string' && (PANEL_VIEWS as readonly string[]).includes(value);
}

/**
 * The tab to open on initial load from the persisted preference.
 *
 * The persisted tab is only honoured on desktop; on narrow viewports the panel
 * is a transient drawer and stays closed by default (no surprise overlay on
 * mobile). Returns null when closed or when the stored value is invalid.
 */
export function resolveInitialPanelTab(persisted: unknown, isDesktop: boolean): PanelView | null {
	if (!isDesktop) return null;
	return isPanelView(persisted) ? persisted : null;
}
