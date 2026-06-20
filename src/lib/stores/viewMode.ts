/**
 * Per-document view-mode — pure, DOM-free helpers.
 *
 * "Read mode" (`true`) hides the editing chrome; "edit mode" (`false`) shows it.
 * A per-document preference is persisted in localStorage; absent one, published
 * documents default to read mode and drafts to edit mode.
 *
 * These helpers hold the mapping/resolution logic so it is unit-testable without
 * a DOM. The localStorage + Svelte-runes glue lives in `viewMode.svelte.ts`.
 */

/** localStorage key prefix for the per-document view-mode preference. */
export const VIEW_MODE_STORAGE_PREFIX = 'orimora:doc-viewmode:';

/** Map a stored value to read-mode: `'read'` → true, `'edit'` → false, else null. */
export function parseStoredViewMode(stored: string | null): boolean | null {
	if (stored === 'read') return true;
	if (stored === 'edit') return false;
	return null;
}

/** Serialize read-mode to its stored string form. */
export function serializeViewMode(readMode: boolean): 'read' | 'edit' {
	return readMode ? 'read' : 'edit';
}

/**
 * Resolve the initial read-mode: a stored per-document preference wins; absent
 * one, published documents open in read mode and drafts in edit mode.
 */
export function resolveInitialViewMode(stored: boolean | null, published: boolean): boolean {
	return stored !== null ? stored : published;
}
