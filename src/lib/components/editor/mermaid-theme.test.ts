import { describe, it, expect } from 'vitest';
import { buildMermaidThemeVariables, withTokenFallbacks } from './mermaid-theme';

describe('withTokenFallbacks (CSS token resolver)', () => {
	it('uses the CSS value when present (trimmed)', () => {
		const tokens = withTokenFallbacks(
			(name) => (name === '--color-accent' ? '  #ff6600  ' : '#111111'),
			false
		);
		expect(tokens.accent).toBe('#ff6600');
		expect(tokens.text).toBe('#111111');
	});

	it('falls back per-key when a variable is missing or empty', () => {
		const tokens = withTokenFallbacks(
			(name) => (name === '--color-accent' ? '#ff6600' : ''),
			false
		);
		expect(tokens.accent).toBe('#ff6600');
		// Every other key resolves to the light fallback, never empty.
		expect(tokens.surface).toBe('#ffffff');
		expect(tokens.text.length).toBeGreaterThan(0);
		expect(tokens.border.length).toBeGreaterThan(0);
	});

	it('uses dark fallbacks in dark mode (mirroring tokens.css)', () => {
		const tokens = withTokenFallbacks(() => '', true);
		expect(tokens.surface).toBe('#1e2026');
		expect(tokens.text).toBe('#e4e6ea');
		expect(tokens.accent).toBe('#4d9bf7');
	});
});

describe('buildMermaidThemeVariables', () => {
	const tokens = withTokenFallbacks(() => '', false);

	it('keeps the background transparent and maps accent to borders, not fills', () => {
		const vars = buildMermaidThemeVariables(tokens, false);
		expect(vars.background).toBe('transparent');
		expect(vars.primaryBorderColor).toBe(tokens.accent);
		// Node fill stays on the subtle tone for label contrast (design doc §7.3)
		expect(vars.primaryColor).toBe(tokens.accentSubtle);
		expect(vars.primaryTextColor).toBe(tokens.text);
	});

	it('names a concrete font so labels are measured in the font they render in', () => {
		const custom = withTokenFallbacks(
			(name) => (name === '--font-sans' ? "'Inter Variable', sans-serif" : ''),
			false
		);

		expect(buildMermaidThemeVariables(custom, false).fontFamily).toBe(
			"'Inter Variable', sans-serif"
		);
		// `inherit` would measure in the page font but render in the document font.
		expect(buildMermaidThemeVariables(tokens, false).fontFamily).not.toBe('inherit');
		expect(String(buildMermaidThemeVariables(tokens, false).fontFamily)).toContain(
			'sans-serif'
		);
	});

	it('puts edge labels on the document surface in both modes', () => {
		const dark = withTokenFallbacks(() => '', true);

		// Mermaid darkens the secondary colour by 30 % for edge labels in dark
		// mode, which turns the dark surface black.
		expect(buildMermaidThemeVariables(dark, true).edgeLabelBackground).toBe(dark.surface);
		expect(buildMermaidThemeVariables(tokens, false).edgeLabelBackground).toBe(tokens.surface);
	});

	it('carries the darkMode flag through', () => {
		expect(buildMermaidThemeVariables(tokens, true).darkMode).toBe(true);
		expect(buildMermaidThemeVariables(tokens, false).darkMode).toBe(false);
	});
});
