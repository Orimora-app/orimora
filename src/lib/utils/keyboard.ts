/**
 * Keyboard-interaction helpers — pure, DOM-light (duck-typed, no `instanceof`),
 * so they unit-test in vitest's node environment.
 */

/**
 * True when the event target is a text-entry surface (`<input>`, `<textarea>`,
 * or a contenteditable element) — i.e. a place where bare-key shortcuts must NOT
 * fire. Duck-typed on `tagName`/`isContentEditable` to avoid `instanceof
 * HTMLElement` (unavailable server-side and in node tests).
 */
export function isTextEntryTarget(target: EventTarget | null): boolean {
	if (!target || typeof target !== 'object') return false;
	const el = target as { tagName?: string; isContentEditable?: boolean };
	const tag = el.tagName?.toLowerCase();
	return tag === 'input' || tag === 'textarea' || el.isContentEditable === true;
}

/**
 * Next index for roving-tabindex keyboard navigation, or `null` when the key is
 * not a navigation key (caller should not preventDefault then). Arrows wrap
 * around; Home/End jump to the ends.
 */
export function rovingIndex(current: number, length: number, key: string): number | null {
	if (length <= 0) return null;
	switch (key) {
		case 'ArrowRight':
		case 'ArrowDown':
			return (current + 1) % length;
		case 'ArrowLeft':
		case 'ArrowUp':
			return (current - 1 + length) % length;
		case 'Home':
			return 0;
		case 'End':
			return length - 1;
		default:
			return null;
	}
}

export type AppShortcut = 'toggle-palette' | 'open-palette' | 'new-document';

interface ShortcutKeyEvent {
	key: string;
	metaKey: boolean;
	ctrlKey: boolean;
	altKey: boolean;
}

/**
 * Maps a keydown to the app-wide shortcut it triggers, or `null`.
 * Mod+K works everywhere; the bare keys only outside text entry and never
 * together with a modifier, so browser and OS shortcuts stay untouched.
 */
export function resolveAppShortcut(e: ShortcutKeyEvent, isTyping: boolean): AppShortcut | null {
	const mod = e.metaKey || e.ctrlKey;
	if (mod && !e.altKey && e.key === 'k') return 'toggle-palette';
	if (isTyping || mod || e.altKey) return null;
	if (e.key === '/') return 'open-palette';
	if (e.key === 'n') return 'new-document';
	return null;
}
