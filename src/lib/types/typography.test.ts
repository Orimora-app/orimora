import { describe, it, expect } from 'vitest';
import {
	typographyPrefsToCSS,
	parseTypographyPrefs,
	DEFAULT_TYPOGRAPHY_PREFS,
	FONT_PRESETS,
} from './typography';

/** Parse the "prop: val; prop: val" output into a lookup. */
function vars(css: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const decl of css.split(';')) {
		const t = decl.trim();
		if (!t) continue;
		const i = t.indexOf(':');
		out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
	}
	return out;
}

describe('typographyPrefsToCSS — font stacks', () => {
	it('emits UI + heading fonts on every preset (overwrite-safe on switch)', () => {
		// Each preset must emit --font-sans / --font-reading-heading / --font-ui-heading
		// so switching presets always overwrites (the apply loop only sets, never removes).
		for (const preset of FONT_PRESETS) {
			const css = vars(
				typographyPrefsToCSS({ ...DEFAULT_TYPOGRAPHY_PREFS, fontPreset: preset })
			);
			expect(css['--font-sans'], preset).toBeTruthy();
			expect(css['--font-reading'], preset).toBeTruthy();
			expect(css['--font-reading-heading'], preset).toBeTruthy();
			expect(css['--font-ui-heading'], preset).toBeTruthy();
		}
	});

	it('a non-brand preset keeps Inter UI and serif headings = reading font', () => {
		const css = vars(
			typographyPrefsToCSS({ ...DEFAULT_TYPOGRAPHY_PREFS, fontPreset: 'buchsatz' })
		);
		expect(css['--font-sans']).toContain('Inter Variable');
		// No display font → reading headings resolve to the reading font (Literata).
		expect(css['--font-reading-heading']).toBe(css['--font-reading']);
		expect(css['--font-reading-heading']).toContain('Literata');
		// UI headings resolve to the UI font (Inter), unchanged.
		expect(css['--font-ui-heading']).toContain('Inter Variable');
	});

	it('the Orimora preset uses Hanken for UI/text and Newsreader for headings', () => {
		const css = vars(
			typographyPrefsToCSS({ ...DEFAULT_TYPOGRAPHY_PREFS, fontPreset: 'orimora' })
		);
		expect(css['--font-sans']).toContain('Hanken Grotesk Variable');
		expect(css['--font-reading']).toContain('Hanken Grotesk Variable');
		expect(css['--font-reading-heading']).toContain('Newsreader Variable');
		expect(css['--font-ui-heading']).toContain('Newsreader Variable');
		expect(css['--font-reading-code']).toContain('JetBrains Mono');
	});

	it('the Orimora Buch preset uses Schibsted Grotesk for UI and Literata for text and headings', () => {
		const css = vars(
			typographyPrefsToCSS({ ...DEFAULT_TYPOGRAPHY_PREFS, fontPreset: 'orimora-book' })
		);
		expect(css['--font-sans']).toContain('Schibsted Grotesk Variable');
		expect(css['--font-reading']).toContain('Literata Variable');
		expect(css['--font-reading-heading']).toContain('Literata Variable');
		expect(css['--font-ui-heading']).toContain('Literata Variable');
	});

	it('parses the orimora-book preset from preferences', () => {
		expect(parseTypographyPrefs({ fontPreset: 'orimora-book' }).fontPreset).toBe(
			'orimora-book'
		);
	});

	it('parses the orimora preset from preferences', () => {
		expect(parseTypographyPrefs({ fontPreset: 'orimora' }).fontPreset).toBe('orimora');
	});
});
