import { describe, it, expect } from 'vitest';
import { parsePalette, paletteAttr, DEFAULT_PALETTE } from './theme-palette';

describe('theme-palette — parsePalette', () => {
	it('accepts every known palette', () => {
		expect(parsePalette({ palette: 'neutral' })).toBe('neutral');
		expect(parsePalette({ palette: 'warm' })).toBe('warm');
		expect(parsePalette({ palette: 'cool' })).toBe('cool');
		expect(parsePalette({ palette: 'custom' })).toBe('custom');
	});

	it('falls back to the default for missing or invalid values', () => {
		expect(parsePalette({})).toBe(DEFAULT_PALETTE);
		expect(parsePalette({ palette: 'rainbow' })).toBe(DEFAULT_PALETTE);
		expect(parsePalette({ palette: 42 })).toBe(DEFAULT_PALETTE);
	});

	it('default palette is neutral (stock look preserved)', () => {
		expect(DEFAULT_PALETTE).toBe('neutral');
	});
});

describe('theme-palette — paletteAttr', () => {
	it('returns null for neutral so the attribute is removed (stock tokens)', () => {
		expect(paletteAttr('neutral')).toBeNull();
	});

	it('returns the palette name for non-neutral palettes', () => {
		expect(paletteAttr('warm')).toBe('warm');
		expect(paletteAttr('cool')).toBe('cool');
		expect(paletteAttr('custom')).toBe('custom');
	});
});
