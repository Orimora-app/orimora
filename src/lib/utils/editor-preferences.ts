/**
 * Reads whether to show the TipTap Focus extension outline on the active block.
 * Default `true` when the key is missing (backward compatible).
 */
export function getEditorBlockFocusHighlight(preferences: unknown): boolean {
	if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) {
		return true;
	}
	const v = (preferences as Record<string, unknown>).editorBlockFocusHighlight;
	return v !== false;
}

export type NestedDocsPosition = 'top' | 'bottom';

/**
 * Reads the user's preferred placement for the NestedDocuments block on a
 * document page.
 *
 * Default = 'top' (grid above the editor) when the key is missing — that
 * matches the previous "Overview" mode that fired for empty parent docs and
 * is the most discoverable spot for newcomers. Existing users with content-
 * heavy docs can switch to 'bottom' in their profile.
 */
export function getNestedDocsPosition(preferences: unknown): NestedDocsPosition {
	if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) {
		return 'top';
	}
	const v = (preferences as Record<string, unknown>).nestedDocsPosition;
	return v === 'bottom' ? 'bottom' : 'top';
}
