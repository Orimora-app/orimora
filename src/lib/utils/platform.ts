/**
 * Platform detection for OS-specific shortcut display.
 *
 * Single responsibility: tell the UI whether to render `⌘` or `Ctrl`
 * for keyboard shortcuts. SSR-safe (returns false on the server, so
 * shortcut labels render as `Ctrl` during SSR; the client re-renders
 * with the correct platform after hydration).
 *
 * Usage:
 *   import { modKeyLabel, formatShortcut } from '#lib/utils/platform.ts';
 *
 *   <kbd>{modKeyLabel}</kbd>             // ⌘ on Mac, Ctrl elsewhere
 *   formatShortcut('mod', 'k')           // ⌘K | Ctrl+K
 *   formatShortcut('mod', 'shift', 'k')  // ⌘⇧K | Ctrl+Shift+K
 */

export const isMac = (() => {
	if (typeof navigator === 'undefined') return false;
	const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
	const platform = nav.userAgentData?.platform ?? navigator.userAgent;
	return /Mac|iPhone|iPad|iPod/i.test(platform);
})();

export const modKeyLabel = isMac ? '⌘' : 'Ctrl';
export const shiftKeyLabel = isMac ? '⇧' : 'Shift';
export const altKeyLabel = isMac ? '⌥' : 'Alt';

/** Format a shortcut for display. Use 'mod' / 'shift' / 'alt' tokens for cross-platform keys. */
export function formatShortcut(...keys: string[]): string {
	const parts = keys.map((k) => {
		if (k === 'mod') return modKeyLabel;
		if (k === 'shift') return shiftKeyLabel;
		if (k === 'alt') return altKeyLabel;
		return k.length === 1 ? k.toUpperCase() : k;
	});
	return parts.join(isMac ? '' : '+');
}
