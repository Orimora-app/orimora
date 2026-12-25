import { describe, it, expect } from 'vitest';
import {
	parsePalette,
	paletteAttr,
	DEFAULT_PALETTE,
	DEFAULT_CUSTOM_COLORS,
	isHexColor,
	parseCustomColors,
	customColorsToVars,
	luminance,
	readableTextFor,
	brandColorVars,
	BRAND_COLOR_PROPS,
} from './theme-palette';

describe('theme-palette — parsePalette', () => {
	it('accepts every known palette', () => {
		expect(parsePalette({ palette: 'neutral' })).toBe('neutral');
		expect(parsePalette({ palette: 'orimora' })).toBe('orimora');
		expect(parsePalette({ palette: 'orimora-blue' })).toBe('orimora-blue');
		expect(parsePalette({ palette: 'warm' })).toBe('warm');
		expect(parsePalette({ palette: 'cool' })).toBe('cool');
		expect(parsePalette({ palette: 'dracula' })).toBe('dracula');
		expect(parsePalette({ palette: 'everforest' })).toBe('everforest');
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
		expect(paletteAttr('orimora-blue')).toBe('orimora-blue');
		expect(paletteAttr('warm')).toBe('warm');
		expect(paletteAttr('cool')).toBe('cool');
		expect(paletteAttr('dracula')).toBe('dracula');
		expect(paletteAttr('everforest')).toBe('everforest');
		expect(paletteAttr('custom')).toBe('custom');
	});
});

describe('theme-palette — custom colours', () => {
	it('validates #rrggbb hex strings', () => {
		expect(isHexColor('#aabbcc')).toBe(true);
		expect(isHexColor('#ABC123')).toBe(true);
		expect(isHexColor('#abc')).toBe(false);
		expect(isHexColor('aabbcc')).toBe(false);
		expect(isHexColor('#gghhii')).toBe(false);
		expect(isHexColor(123)).toBe(false);
	});

	it('parses valid anchors and falls back per-field', () => {
		expect(parseCustomColors({ customBg: '#102030', customText: '#fafafa' })).toEqual({
			bg: '#102030',
			text: '#fafafa',
		});
		expect(parseCustomColors({ customBg: 'nope' })).toEqual(DEFAULT_CUSTOM_COLORS);
		expect(parseCustomColors({})).toEqual(DEFAULT_CUSTOM_COLORS);
	});

	it('maps anchors to the two inline custom-properties', () => {
		expect(customColorsToVars({ bg: '#111111', text: '#eeeeee' })).toEqual([
			['--custom-bg', '#111111'],
			['--custom-text', '#eeeeee'],
		]);
	});

	it('computes luminance (white brighter than black)', () => {
		expect(luminance('#ffffff')).toBeCloseTo(1, 5);
		expect(luminance('#000000')).toBeCloseTo(0, 5);
		expect(luminance('#ffffff')).toBeGreaterThan(luminance('#808080'));
	});

	it('suggests dark text on light backgrounds and light text on dark', () => {
		expect(readableTextFor('#ffffff')).toBe('#1a1a1a');
		expect(readableTextFor('#f4ecd8')).toBe('#1a1a1a'); // papyrus → dark text
		expect(readableTextFor('#1c1712')).toBe('#f5f5f5'); // dark brown → light text
		expect(readableTextFor('#000000')).toBe('#f5f5f5');
	});
});

describe('theme-palette — brandColorVars', () => {
	it('should set exactly the properties that are removed again', () => {
		expect(brandColorVars('#0069db').map(([prop]) => prop)).toEqual([...BRAND_COLOR_PROPS]);
	});

	it('should put light text on a dark brand colour', () => {
		expect(Object.fromEntries(brandColorVars('#0a4475'))['--color-on-accent']).toBe('#f5f5f5');
	});

	it('should put dark text on a light brand colour', () => {
		expect(Object.fromEntries(brandColorVars('#ffd400'))['--color-on-accent']).toBe('#1a1a1a');
	});
});
