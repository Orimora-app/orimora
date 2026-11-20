/**
 * Where the tour card goes, as a pure function of the measured boxes.
 *
 * - Narrow viewports: docked to the bottom edge, whatever the anchor is.
 * - No (visible) anchor: centred.
 * - Otherwise next to the anchor: below, above, right or left, whichever side
 *   has room first, clamped so the card never leaves the viewport.
 */
export interface Box {
	top: number;
	left: number;
	width: number;
	height: number;
}

export interface Size {
	width: number;
	height: number;
}

export type TourPlacement =
	{ mode: 'docked' } | { mode: 'centered' } | { mode: 'anchored'; top: number; left: number };

export const TOUR_DOCK_BREAKPOINT = 640;
const GAP = 12;
const MARGIN = 12;

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(value, Math.max(min, max)));
}

/** The part of `box` inside the viewport, or null when nothing of it shows. */
export function visibleBox(box: Box, viewport: Size): Box | null {
	const top = Math.max(box.top, 0);
	const left = Math.max(box.left, 0);
	const bottom = Math.min(box.top + box.height, viewport.height);
	const right = Math.min(box.left + box.width, viewport.width);
	if (bottom - top < 1 || right - left < 1) return null;
	return { top, left, width: right - left, height: bottom - top };
}

export function placeTourCard(anchor: Box | null, viewport: Size, card: Size): TourPlacement {
	if (viewport.width < TOUR_DOCK_BREAKPOINT) return { mode: 'docked' };
	if (!anchor) return { mode: 'centered' };

	const maxLeft = viewport.width - card.width - MARGIN;
	const maxTop = viewport.height - card.height - MARGIN;
	const alignedLeft = clamp(anchor.left, MARGIN, maxLeft);
	const alignedTop = clamp(anchor.top, MARGIN, maxTop);

	const below = anchor.top + anchor.height + GAP;
	if (below + card.height + MARGIN <= viewport.height) {
		return { mode: 'anchored', top: below, left: alignedLeft };
	}
	const above = anchor.top - GAP - card.height;
	if (above >= MARGIN) return { mode: 'anchored', top: above, left: alignedLeft };

	const right = anchor.left + anchor.width + GAP;
	if (right + card.width + MARGIN <= viewport.width) {
		return { mode: 'anchored', top: alignedTop, left: right };
	}
	const left = anchor.left - GAP - card.width;
	if (left >= MARGIN) return { mode: 'anchored', top: alignedTop, left };

	return { mode: 'centered' };
}
