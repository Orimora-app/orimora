import { describe, it, expect } from 'vitest';
import {
	initialViewport,
	clampScale,
	zoomAround,
	zoomCentred,
	pan,
	pointerDistance,
	midpoint,
	toCssTransform,
	MIN_SCALE,
	MAX_SCALE,
	ZOOM_STEP,
} from './diagram-viewport';

describe('clampScale', () => {
	it('keeps a sane value untouched', () => {
		expect(clampScale(2)).toBe(2);
	});

	it('clamps both ends', () => {
		expect(clampScale(0.001)).toBe(MIN_SCALE);
		expect(clampScale(1000)).toBe(MAX_SCALE);
	});

	it('falls back to 1 for NaN and Infinity rather than producing a blank view', () => {
		expect(clampScale(Number.NaN)).toBe(1);
		expect(clampScale(Number.POSITIVE_INFINITY)).toBe(MAX_SCALE);
	});
});

describe('zoomAround', () => {
	it('keeps the focal point fixed on screen', () => {
		const focal = { x: 120, y: -40 };
		const before = { scale: 1, x: 10, y: 5 };
		const after = zoomAround(before, 2, focal);
		// Screen position of the focal point: (focal - offset) is the model-space
		// vector; after scaling it must land on the same screen pixel.
		const screenBefore = {
			x: (focal.x - before.x) / before.scale,
			y: (focal.y - before.y) / before.scale,
		};
		const screenAfter = {
			x: (focal.x - after.x) / after.scale,
			y: (focal.y - after.y) / after.scale,
		};
		expect(screenAfter.x).toBeCloseTo(screenBefore.x, 10);
		expect(screenAfter.y).toBeCloseTo(screenBefore.y, 10);
	});

	it('does not drift sideways once a limit is reached', () => {
		const atMax = { scale: MAX_SCALE, x: 33, y: 44 };
		expect(zoomAround(atMax, 2, { x: 100, y: 100 })).toEqual(atMax);
		const atMin = { scale: MIN_SCALE, x: 33, y: 44 };
		expect(zoomAround(atMin, 0.5, { x: 100, y: 100 })).toEqual(atMin);
	});

	it('is reversible within the limits', () => {
		const start = initialViewport();
		const focal = { x: 80, y: 20 };
		const there = zoomAround(start, ZOOM_STEP, focal);
		const back = zoomAround(there, 1 / ZOOM_STEP, focal);
		expect(back.scale).toBeCloseTo(start.scale, 10);
		expect(back.x).toBeCloseTo(start.x, 10);
		expect(back.y).toBeCloseTo(start.y, 10);
	});

	it('leaves the offset alone when zooming about the centre from the origin', () => {
		expect(zoomCentred(initialViewport(), 2)).toEqual({ scale: 2, x: 0, y: 0 });
	});
});

describe('pan', () => {
	it('adds the delta and keeps the scale', () => {
		expect(pan({ scale: 3, x: 1, y: 2 }, 10, -5)).toEqual({ scale: 3, x: 11, y: -3 });
	});
});

describe('pinch helpers', () => {
	it('measures distance and midpoint of two pointers', () => {
		const a = { x: 0, y: 0 };
		const b = { x: 3, y: 4 };
		expect(pointerDistance(a, b)).toBe(5);
		expect(midpoint(a, b)).toEqual({ x: 1.5, y: 2 });
	});

	it('reports zero for coincident pointers so the caller can skip the division', () => {
		expect(pointerDistance({ x: 7, y: 7 }, { x: 7, y: 7 })).toBe(0);
	});
});

describe('toCssTransform', () => {
	it('orders translate before scale, matching the maths', () => {
		expect(toCssTransform({ scale: 2, x: 10, y: -4 })).toBe('translate(10px, -4px) scale(2)');
	});
});
