import { describe, it, expect } from 'vitest';
import { clampWidth, resizeWidth, parseStoredWidth, resizeByKey } from './resizablePanel';

describe('resizablePanel — clampWidth', () => {
	it('clamps below min and above max, passes through in range', () => {
		expect(clampWidth(50, 200, 520)).toBe(200);
		expect(clampWidth(600, 200, 520)).toBe(520);
		expect(clampWidth(300, 200, 520)).toBe(300);
	});
});

describe('resizablePanel — resizeWidth', () => {
	it('left panel widens on positive deltaX (handle on right edge)', () => {
		expect(resizeWidth(260, 40, 'left', 200, 520)).toBe(300);
		expect(resizeWidth(260, -40, 'left', 200, 520)).toBe(220);
	});

	it('right panel widens on negative deltaX (handle on left edge)', () => {
		expect(resizeWidth(320, -40, 'right', 260, 720)).toBe(360);
		expect(resizeWidth(320, 40, 'right', 260, 720)).toBe(280);
	});

	it('clamps to the bounds in both directions', () => {
		expect(resizeWidth(500, 200, 'left', 200, 520)).toBe(520);
		expect(resizeWidth(260, -200, 'left', 200, 520)).toBe(200);
	});
});

describe('resizablePanel — parseStoredWidth', () => {
	it('returns the width when valid', () => {
		expect(parseStoredWidth('300', 200, 520)).toBe(300);
	});

	it('returns null when absent', () => {
		expect(parseStoredWidth(null, 200, 520)).toBeNull();
	});

	it('returns null when out of range', () => {
		expect(parseStoredWidth('100', 200, 520)).toBeNull();
		expect(parseStoredWidth('999', 200, 520)).toBeNull();
	});

	it('returns null for a non-numeric value', () => {
		expect(parseStoredWidth('abc', 200, 520)).toBeNull();
	});
});

describe('resizablePanel — resizeByKey (right-docked panel)', () => {
	const min = 260;
	const max = 720;

	it('ArrowLeft widens, ArrowRight narrows (16px step)', () => {
		expect(resizeByKey(320, 'ArrowLeft', false, 'right', min, max)).toBe(336);
		expect(resizeByKey(320, 'ArrowRight', false, 'right', min, max)).toBe(304);
	});

	it('Shift makes a 48px step', () => {
		expect(resizeByKey(320, 'ArrowLeft', true, 'right', min, max)).toBe(368);
	});

	it('Home → widest, End → narrowest', () => {
		expect(resizeByKey(320, 'Home', false, 'right', min, max)).toBe(max);
		expect(resizeByKey(320, 'End', false, 'right', min, max)).toBe(min);
	});

	it('clamps at the bounds', () => {
		expect(resizeByKey(710, 'ArrowLeft', true, 'right', min, max)).toBe(max);
		expect(resizeByKey(270, 'ArrowRight', true, 'right', min, max)).toBe(min);
	});

	it('returns null for non-resize keys', () => {
		expect(resizeByKey(320, 'Enter', false, 'right', min, max)).toBeNull();
	});

	it('mirrors direction for a left-docked panel (ArrowRight widens)', () => {
		expect(resizeByKey(260, 'ArrowRight', false, 'left', 200, 520)).toBe(276);
		expect(resizeByKey(260, 'ArrowLeft', false, 'left', 200, 520)).toBe(244);
	});
});
