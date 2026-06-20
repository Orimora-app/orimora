/**
 * Resizable-panel geometry — pure, DOM-free helpers (unit-tested). The reactive
 * pointer-drag wrapper lives in `resizablePanel.svelte.ts`.
 */

/** Which edge carries the resize handle. A left-docked panel's handle is on its
 * right edge (drag right → wider); a right-docked panel's handle is on its left
 * edge (drag left → wider), so its drag delta is inverted. */
export type ResizeSide = 'left' | 'right';

export function clampWidth(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

/** New width during a drag, given the pointer delta on the X axis. */
export function resizeWidth(
	startWidth: number,
	deltaX: number,
	side: ResizeSide,
	min: number,
	max: number
): number {
	const signed = side === 'left' ? deltaX : -deltaX;
	return clampWidth(startWidth + signed, min, max);
}

/** Parse a persisted width; returns null when absent, non-numeric, or out of
 * the [min, max] range (so the caller keeps its default). */
export function parseStoredWidth(stored: string | null, min: number, max: number): number | null {
	if (!stored) return null;
	const w = parseInt(stored, 10);
	if (Number.isNaN(w) || w < min || w > max) return null;
	return w;
}

/**
 * New width for a keyboard resize (WAI-ARIA separator pattern), or null when the
 * key isn't a resize key. Arrows step (48px with Shift); Home → widest, End →
 * narrowest. For a right-docked panel ArrowLeft widens (mirrors the handle on
 * its left edge); for a left-docked panel ArrowRight widens.
 */
export function resizeByKey(
	current: number,
	key: string,
	shift: boolean,
	side: ResizeSide,
	min: number,
	max: number
): number | null {
	const step = shift ? 48 : 16;
	const widenKey = side === 'right' ? 'ArrowLeft' : 'ArrowRight';
	const narrowKey = side === 'right' ? 'ArrowRight' : 'ArrowLeft';
	if (key === widenKey) return clampWidth(current + step, min, max);
	if (key === narrowKey) return clampWidth(current - step, min, max);
	if (key === 'Home') return max;
	if (key === 'End') return min;
	return null;
}
