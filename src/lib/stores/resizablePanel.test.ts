import { describe, it, expect } from 'vitest';
import { clampWidth, resizeWidth, parseStoredWidth } from './resizablePanel';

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
