/**
 * Pure zoom/pan maths for the diagram fullscreen viewer.
 *
 * Kept free of DOM so the awkward part — keeping the point under the cursor
 * fixed while scaling — is unit-testable. `mermaid-fullscreen.ts` owns the
 * elements and only feeds numbers through here.
 */

export interface Viewport {
	/** Scale factor; 1 means "fitted to the container". */
	scale: number;
	/** Translation in container pixels, applied after scaling. */
	x: number;
	y: number;
}

export const MIN_SCALE = 0.2;
export const MAX_SCALE = 8;
/** One wheel notch or one button press. */
export const ZOOM_STEP = 1.2;

export function initialViewport(): Viewport {
	return { scale: 1, x: 0, y: 0 };
}

export function clampScale(scale: number): number {
	// Only NaN needs the fallback — Math.max propagates it instead of clamping.
	// Infinity is a legitimate "as far as it goes" and lands on MAX_SCALE.
	if (Number.isNaN(scale)) return 1;
	return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/**
 * Scales around a focal point, so whatever sits under the cursor stays under
 * the cursor. `focal` is relative to the container's centre, because the
 * transform origin is the centre too.
 *
 * Derivation: a point p maps to `p * scale + offset`. To keep its screen
 * position across a scale change, the offset has to absorb the difference:
 * `offset' = focal - (focal - offset) * (scale' / scale)`.
 */
export function zoomAround(
	view: Viewport,
	factor: number,
	focal: { x: number; y: number }
): Viewport {
	const next = clampScale(view.scale * factor);
	// Hitting a limit must not shift the image sideways.
	if (next === view.scale) return view;
	const ratio = next / view.scale;
	return {
		scale: next,
		x: focal.x - (focal.x - view.x) * ratio,
		y: focal.y - (focal.y - view.y) * ratio,
	};
}

/** Zooms about the centre — used by the keyboard and the buttons. */
export function zoomCentred(view: Viewport, factor: number): Viewport {
	return zoomAround(view, factor, { x: 0, y: 0 });
}

export function pan(view: Viewport, dx: number, dy: number): Viewport {
	return { ...view, x: view.x + dx, y: view.y + dy };
}

/**
 * Distance between two pointers, for pinch zoom. Returns 0 when they coincide
 * so the caller can skip a division by zero.
 */
export function pointerDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

export function midpoint(
	a: { x: number; y: number },
	b: { x: number; y: number }
): { x: number; y: number } {
	return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function toCssTransform(view: Viewport): string {
	return `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
}
