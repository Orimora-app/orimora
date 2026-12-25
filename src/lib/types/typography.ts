/**
 * Typography preferences stored in users.preferences JSONB.
 * These are purely visual/CSS – they never touch the document content format,
 * markdown serialisation or any export path.
 *
 * All fonts are self-hosted via @fontsource (OFL). No external network requests.
 */

export const FONT_PRESETS = [
	'buchsatz',
	'editorial',
	'ibm-plex',
	'system',
	'jakarta',
	'mono-doc',
	'orimora',
	'orimora-book',
] as const;
export type FontPreset = (typeof FONT_PRESETS)[number];

interface FontPresetMeta {
	label: string;
	/** Human-readable subtitle shown in the settings card */
	description: string;
	/** Font family for body/reading text */
	readingStack: string;
	/** Font family for code blocks within the reading area */
	codeStack: string;
	/** Representative sample text font for the preset card */
	sampleFont: string;
	/**
	 * Optional UI-chrome font (sidebar, toolbar, buttons). When absent the global
	 * `--font-sans` (Inter) is kept — only a brand preset overrides it.
	 */
	uiStack?: string;
	/**
	 * Optional display font for large headings (reading h1–h3 + UI h1/h2). When
	 * absent, headings inherit the reading / UI font (current behaviour).
	 */
	displayStack?: string;
}

export const FONT_PRESET_META: Record<FontPreset, FontPresetMeta> = {
	buchsatz: {
		label: 'Digitaler Buchsatz',
		description: 'Literata · warm, screen-optimised, optical sizing',
		readingStack: "'Literata Variable', Georgia, serif",
		codeStack: "'JetBrains Mono Variable', ui-monospace, monospace",
		sampleFont: "'Literata Variable', Georgia, serif",
	},
	editorial: {
		label: 'Editorial Modern',
		description: 'Source Serif 4 · classic, Adobe quality, variable',
		readingStack: "'Source Serif 4 Variable', Georgia, serif",
		codeStack: "'JetBrains Mono Variable', ui-monospace, monospace",
		sampleFont: "'Source Serif 4 Variable', Georgia, serif",
	},
	'ibm-plex': {
		label: 'Developer Aesthetic',
		description: 'IBM Plex family · unified humanist design language',
		readingStack: "'IBM Plex Serif', Georgia, serif",
		codeStack: "'IBM Plex Mono', ui-monospace, monospace",
		sampleFont: "'IBM Plex Serif', Georgia, serif",
	},
	system: {
		label: 'System / Minimal',
		description: 'Inter · clean UI font, no extra reading serif',
		readingStack: "'Inter Variable', system-ui, sans-serif",
		codeStack: "'JetBrains Mono Variable', ui-monospace, monospace",
		sampleFont: "'Inter Variable', system-ui, sans-serif",
	},
	jakarta: {
		label: 'Geometric Sans',
		description: 'Plus Jakarta Sans · modern, geometric, friendly',
		readingStack: "'Plus Jakarta Sans Variable', system-ui, sans-serif",
		codeStack: "'JetBrains Mono Variable', ui-monospace, monospace",
		sampleFont: "'Plus Jakarta Sans Variable', system-ui, sans-serif",
	},
	'mono-doc': {
		label: 'Mono Everything',
		description: 'JetBrains Mono · terminal aesthetic, full monospace',
		readingStack: "'JetBrains Mono Variable', ui-monospace, monospace",
		codeStack: "'JetBrains Mono Variable', ui-monospace, monospace",
		sampleFont: "'JetBrains Mono Variable', ui-monospace, monospace",
	},
	orimora: {
		label: 'Orimora',
		description: 'Newsreader (Überschriften) + Hanken Grotesk (Text & UI) · die Markenschrift',
		readingStack: "'Hanken Grotesk Variable', system-ui, sans-serif",
		codeStack: "'JetBrains Mono Variable', ui-monospace, monospace",
		sampleFont: "'Newsreader Variable', Georgia, serif",
		// Brand preset: Hanken across the whole app chrome, Newsreader for headings.
		uiStack: "'Hanken Grotesk Variable', system-ui, sans-serif",
		displayStack: "'Newsreader Variable', Georgia, serif",
	},
	'orimora-book': {
		label: 'Orimora Buch',
		description: 'Literata (Text & Überschriften) + Schibsted Grotesk (UI) · wie orimora.com',
		readingStack: "'Literata Variable', Georgia, serif",
		codeStack: "'JetBrains Mono Variable', ui-monospace, monospace",
		sampleFont: "'Literata Variable', Georgia, serif",
		// The typography of orimora.com: Literata for reading and headings,
		// Schibsted Grotesk across the app chrome.
		uiStack: "'Schibsted Grotesk Variable', system-ui, sans-serif",
		displayStack: "'Literata Variable', Georgia, serif",
	},
};

/** The global UI sans stack (matches tokens.css `--font-sans`); the default when a preset has no `uiStack`. */
const DEFAULT_UI_STACK = "'Inter Variable', system-ui, -apple-system, 'Segoe UI', sans-serif";

export const TYPE_SCALES = [
	{ value: 1.125, label: 'Minor Second', ratio: '×1.125' },
	{ value: 1.2, label: 'Minor Third', ratio: '×1.2' },
	{ value: 1.25, label: 'Major Third', ratio: '×1.25 (default)' },
	{ value: 1.333, label: 'Perfect Fourth', ratio: '×1.333' },
	{ value: 1.414, label: 'Augmented Fourth', ratio: '×1.414' },
] as const;

export interface TypographyPrefs {
	fontPreset: FontPreset;
	/** Base body font size in px. Range: 14–20. */
	fontSize: number;
	/** Line height (unitless). Range: 1.3–1.8. */
	lineHeight: number;
	/** Optimal line length in ch units. Range: 50–85. */
	measure: number;
	/** Letter spacing in em. Range: -0.02–0.05. */
	letterSpacing: number;
	/** Modular scale ratio for headings. */
	typeScale: number;
}

export const DEFAULT_TYPOGRAPHY_PREFS: TypographyPrefs = {
	fontPreset: 'buchsatz',
	fontSize: 16,
	lineHeight: 1.6,
	measure: 65,
	letterSpacing: 0,
	typeScale: 1.25,
};

const VALID_SCALES = new Set([1.125, 1.2, 1.25, 1.333, 1.414]);

/** Safely extracts and validates typography prefs from the JSONB preferences blob. */
export function parseTypographyPrefs(prefs: Record<string, unknown>): TypographyPrefs {
	const t = prefs as Partial<TypographyPrefs>;
	const d = DEFAULT_TYPOGRAPHY_PREFS;
	return {
		fontPreset: FONT_PRESETS.includes(t.fontPreset as FontPreset)
			? (t.fontPreset as FontPreset)
			: d.fontPreset,
		fontSize:
			typeof t.fontSize === 'number' && t.fontSize >= 14 && t.fontSize <= 20
				? t.fontSize
				: d.fontSize,
		lineHeight:
			typeof t.lineHeight === 'number' && t.lineHeight >= 1.3 && t.lineHeight <= 1.8
				? t.lineHeight
				: d.lineHeight,
		measure:
			typeof t.measure === 'number' && t.measure >= 50 && t.measure <= 85
				? t.measure
				: d.measure,
		letterSpacing:
			typeof t.letterSpacing === 'number' &&
			t.letterSpacing >= -0.02 &&
			t.letterSpacing <= 0.05
				? t.letterSpacing
				: d.letterSpacing,
		typeScale: VALID_SCALES.has(t.typeScale as number) ? (t.typeScale as number) : d.typeScale,
	};
}

/** Converts typography prefs to a CSS custom-properties string for inline style injection on <html>. */
export function typographyPrefsToCSS(prefs: TypographyPrefs): string {
	const s = prefs.typeScale;
	const { readingStack, codeStack, uiStack, displayStack } = FONT_PRESET_META[prefs.fontPreset];
	// Emit the UI + heading fonts on EVERY preset (not just brand ones) so switching
	// presets always overwrites — the apply loop only sets, never removes. Non-brand
	// presets resolve to their existing fonts, so the visual result is unchanged.
	const ui = uiStack ?? DEFAULT_UI_STACK;
	const readingHeading = displayStack ?? readingStack; // reading h1–h3
	const uiHeading = displayStack ?? ui; // UI h1/h2
	const h1 = (s ** 5).toFixed(4);
	const h2 = (s ** 4).toFixed(4);
	const h3 = (s ** 3).toFixed(4);
	const h4 = (s ** 2).toFixed(4);
	const h5 = s.toFixed(4);
	// Content max-width in px: the `ch` unit resolves differently per font context,
	// so we compute a pixel-based value for consistent width across editor, title,
	// toolbar, etc. Average character advance ≈ 0.5 × fontSize for proportional fonts.
	const HORIZONTAL_PADDING = 96; // 48px × 2
	const contentMaxPx = Math.round(prefs.measure * prefs.fontSize * 0.5) + HORIZONTAL_PADDING;
	return [
		`--font-sans: ${ui}`,
		`--font-reading: ${readingStack}`,
		`--font-reading-code: ${codeStack}`,
		`--font-reading-heading: ${readingHeading}`,
		`--font-ui-heading: ${uiHeading}`,
		`--font-base-size: ${prefs.fontSize}px`,
		`--line-height-reading: ${prefs.lineHeight}`,
		`--measure: ${prefs.measure}ch`,
		`--content-max-width: ${contentMaxPx}px`,
		`--letter-spacing-body: ${prefs.letterSpacing}em`,
		`--type-scale: ${s}`,
		`--text-reading-h1: calc(var(--font-base-size) * ${h1})`,
		`--text-reading-h2: calc(var(--font-base-size) * ${h2})`,
		`--text-reading-h3: calc(var(--font-base-size) * ${h3})`,
		`--text-reading-h4: calc(var(--font-base-size) * ${h4})`,
		`--text-reading-h5: calc(var(--font-base-size) * ${h5})`,
	].join('; ');
}
