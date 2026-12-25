/**
 * Colour palette preference stored in users.preferences JSONB.
 *
 * The palette is the "tint" axis, ORTHOGONAL to the light/dark "brightness" axis
 * (`theme` / ThemeMode). They combine on <html> as two attributes:
 *
 *   <html data-theme="dark" data-palette="warm">
 *
 * `neutral` is the default and applies NO `data-palette` attribute, so the
 * stock light/dark tokens in tokens.css remain untouched (standard look is
 * preserved exactly). `warm` / `cool` are curated overlays that only redefine
 * the surface/text/border tokens on top of the active light or dark base.
 *
 * `custom` is reserved for Phase 2 (user-picked background + text, shades
 * derived) — declared here for forward-compatible validation, but not yet
 * offered in the UI.
 *
 * Like typography, this is purely visual/CSS — it never touches document
 * content, markdown serialisation or any export path.
 */

export const PALETTES = [
	'neutral',
	'orimora',
	'orimora-blue',
	'warm',
	'cool',
	'dracula',
	'everforest',
	'custom',
] as const;
export type Palette = (typeof PALETTES)[number];

interface PaletteMeta {
	label: string;
	description: string;
	/** Representative swatches for the settings card preview. */
	swatch: { bg: string; surface: string; text: string; accent: string };
	/** Hidden from the picker until its feature ships. */
	comingSoon?: boolean;
}

export const PALETTE_META: Record<Palette, PaletteMeta> = {
	neutral: {
		label: 'Neutral',
		description: 'Der Standard — klares Schwarz auf Weiß bzw. Dunkelgrau.',
		swatch: { bg: '#ffffff', surface: '#f8f9fa', text: '#1a1a1a', accent: '#0069db' },
	},
	orimora: {
		label: 'Orimora Terrakotta',
		description: 'Die Markenfarben — Pergament & Terrakotta (hell), Espresso (dunkel).',
		swatch: { bg: '#f3eee4', surface: '#fcfaf5', text: '#211d18', accent: '#c5562c' },
	},
	'orimora-blue': {
		label: 'Orimora Blau',
		description: 'Papier, Tinte und Preußischblau — die Farben von orimora.com.',
		swatch: { bg: '#f6f2ea', surface: '#fbf9f3', text: '#1e1a15', accent: '#0a4475' },
	},
	warm: {
		label: 'Warm',
		description: 'Papyrustöne mit sehr dunklem Braun als Schrift.',
		swatch: { bg: '#f9f2e1', surface: '#fdf9f0', text: '#3a2a1d', accent: '#0069db' },
	},
	cool: {
		label: 'Kühl',
		description: 'Ruhige Blaugrau-Töne mit dunklem Schiefer als Schrift.',
		swatch: { bg: '#eef2f6', surface: '#f4f7fa', text: '#1b2733', accent: '#0069db' },
	},
	dracula: {
		label: 'Dracula',
		description: 'Das ikonische Dark-Theme mit lila Akzent (hell: Alucard).',
		swatch: { bg: '#282a36', surface: '#343746', text: '#f8f8f2', accent: '#bd93f9' },
	},
	everforest: {
		label: 'Everforest',
		description: 'Weiches Waldgrün, augenschonend (hell + dunkel).',
		swatch: { bg: '#2d353b', surface: '#343f44', text: '#d3c6aa', accent: '#a7c080' },
	},
	custom: {
		label: 'Eigene Farben',
		description: 'Hintergrund- und Schriftfarbe selbst wählen.',
		swatch: { bg: '#ffffff', surface: '#f8f9fa', text: '#1a1a1a', accent: '#0069db' },
	},
};

export const DEFAULT_PALETTE: Palette = 'neutral';

/** Safely extracts the palette from the JSONB preferences blob. */
export function parsePalette(prefs: Record<string, unknown>): Palette {
	const p = prefs.palette;
	return PALETTES.includes(p as Palette) ? (p as Palette) : DEFAULT_PALETTE;
}

/**
 * The value to write to `data-palette` for a palette, or `null` when the
 * attribute must be REMOVED (neutral → stock tokens). Single source of truth so
 * the theme store and the SSR init script stay in sync.
 */
export function paletteAttr(palette: Palette): string | null {
	return palette === 'neutral' ? null : palette;
}

/* ── Custom palette (Phase 2) ──────────────────────────────────────────────────
 * The user picks two anchor colours — background + text. Every other token is
 * derived in tokens.css (`[data-palette='custom']`) as a `color-mix` PROPORTION
 * between those two anchors, so the result is coherent whether the chosen
 * background is light or dark. Only these two inline vars cross the JS↔CSS
 * boundary; the derivation lives entirely in CSS.
 */

export interface CustomColors {
	/** Background anchor (#rrggbb). */
	bg: string;
	/** Text anchor (#rrggbb). */
	text: string;
}

export const DEFAULT_CUSTOM_COLORS: CustomColors = { bg: '#ffffff', text: '#1a1a1a' };

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: unknown): value is string {
	return typeof value === 'string' && HEX_RE.test(value);
}

/** Safely extracts the two custom anchor colours from the preferences blob. */
export function parseCustomColors(prefs: Record<string, unknown>): CustomColors {
	return {
		bg: isHexColor(prefs.customBg) ? prefs.customBg : DEFAULT_CUSTOM_COLORS.bg,
		text: isHexColor(prefs.customText) ? prefs.customText : DEFAULT_CUSTOM_COLORS.text,
	};
}

/** The two inline custom-properties to set on <html> for a custom palette. */
export function customColorsToVars(colors: CustomColors): [string, string][] {
	return [
		['--custom-bg', colors.bg],
		['--custom-text', colors.text],
	];
}

/** Relative luminance (sRGB, WCAG formula) in 0..1 for a #rrggbb hex. */
export function luminance(hex: string): number {
	const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
	if (!m) return 1;
	const channel = (h: string) => {
		const c = parseInt(h, 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(m[1]!) + 0.7152 * channel(m[2]!) + 0.0722 * channel(m[3]!);
}

/**
 * Suggests a readable text anchor (near-black or near-white) for a chosen
 * background — the "Auto" harmony helper. Not a hard WCAG gate (custom is an
 * individual, freely-resettable choice), just a sensible starting point.
 */
export function readableTextFor(bgHex: string): string {
	return luminance(bgHex) > 0.45 ? '#1a1a1a' : '#f5f5f5';
}

/**
 * The inline custom-properties a team's brand colour sets on <html>. They win
 * over every palette's accent (inline > stylesheet). `--color-on-accent` follows
 * the brand colour, so text on a light brand colour stays readable.
 */
export function brandColorVars(brand: string): [string, string][] {
	return [
		['--color-accent', brand],
		['--color-accent-hover', `color-mix(in srgb, ${brand} 80%, black)`],
		['--color-accent-subtle', `color-mix(in srgb, ${brand} 10%, white)`],
		['--color-on-accent', readableTextFor(brand)],
	];
}

export const BRAND_COLOR_PROPS = [
	'--color-accent',
	'--color-accent-hover',
	'--color-accent-subtle',
	'--color-on-accent',
] as const;
