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

export const PALETTES = ['neutral', 'warm', 'cool', 'custom'] as const;
export type Palette = (typeof PALETTES)[number];

interface PaletteMeta {
	label: string;
	description: string;
	/** Representative swatches for the settings card preview: [bg, surface, text, accentish]. */
	swatch: { bg: string; surface: string; text: string };
	/** Hidden from the picker until its feature ships (Phase 2). */
	comingSoon?: boolean;
}

export const PALETTE_META: Record<Palette, PaletteMeta> = {
	neutral: {
		label: 'Neutral',
		description: 'Der Standard — klares Schwarz auf Weiß bzw. Dunkelgrau.',
		swatch: { bg: '#ffffff', surface: '#f8f9fa', text: '#1a1a1a' },
	},
	warm: {
		label: 'Warm',
		description: 'Papyrustöne mit sehr dunklem Braun als Schrift.',
		swatch: { bg: '#f4ecd8', surface: '#faf4e6', text: '#3b2a1e' },
	},
	cool: {
		label: 'Kühl',
		description: 'Ruhige Blaugrau-Töne mit dunklem Schiefer als Schrift.',
		swatch: { bg: '#eef2f6', surface: '#f4f7fa', text: '#1b2733' },
	},
	custom: {
		label: 'Eigene Farben',
		description: 'Hintergrund- und Schriftfarbe selbst wählen.',
		swatch: { bg: '#ffffff', surface: '#f8f9fa', text: '#1a1a1a' },
		comingSoon: true,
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
