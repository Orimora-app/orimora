/**
 * UX-D: Mermaid diagrams follow the app's two-axis theming (brightness via
 * `data-theme` × tint palette via `data-palette`) instead of a static grey
 * `neutral` theme. Colors are read from the CSS tokens at render time, so the
 * palette accent propagates automatically; the diagram background stays
 * transparent (the document page provides the surface).
 */

export interface MermaidThemeTokens {
	accent: string;
	accentSubtle: string;
	surface: string;
	text: string;
	textSecondary: string;
	border: string;
	/** Font stack of the app UI, the font diagrams are measured and drawn in. */
	fontFamily: string;
}

/** Mirrors `--font-sans` in tokens.css without the web font, which may not be loaded. */
const FALLBACK_FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";

const FALLBACK_LIGHT: Omit<MermaidThemeTokens, 'fontFamily'> = {
	accent: '#0069db',
	accentSubtle: '#e8f0fe',
	surface: '#ffffff',
	text: '#1a1a1a',
	textSecondary: '#4a5568',
	border: '#e8ebed',
};

const FALLBACK_DARK: Omit<MermaidThemeTokens, 'fontFamily'> = {
	// Mirrors tokens.css [data-theme='dark'] exactly.
	accent: '#4d9bf7',
	accentSubtle: '#1a2d44',
	surface: '#1e2026',
	text: '#e4e6ea',
	textSecondary: '#9aa0ab',
	border: '#2e3138',
};

/**
 * Maps app tokens to Mermaid `base`-theme variables. Pure — unit-testable.
 * Deliberate restraint (design doc §7.3): the palette drives accents and
 * edges; node FILLS stay on the subtle/surface tones so labels keep contrast.
 */
export function buildMermaidThemeVariables(
	tokens: MermaidThemeTokens,
	darkMode: boolean
): Record<string, unknown> {
	return {
		darkMode,
		background: 'transparent',
		// A concrete stack, not `inherit`: Mermaid measures labels outside the
		// document, so an inherited reading font would clip them.
		fontFamily: tokens.fontFamily,
		fontSize: '14px',
		// Node fill + text + border
		primaryColor: tokens.accentSubtle,
		primaryTextColor: tokens.text,
		primaryBorderColor: tokens.accent,
		// Edges / arrows and their labels. Set explicitly: left unset, Mermaid
		// darkens the secondary colour by 30 % in dark mode, i.e. near black.
		lineColor: tokens.textSecondary,
		edgeLabelBackground: tokens.surface,
		// Secondary/tertiary surfaces (subgraphs, notes, sequence boxes)
		secondaryColor: tokens.surface,
		tertiaryColor: tokens.surface,
		secondaryTextColor: tokens.text,
		tertiaryTextColor: tokens.text,
		secondaryBorderColor: tokens.border,
		tertiaryBorderColor: tokens.border,
		noteBkgColor: tokens.accentSubtle,
		noteTextColor: tokens.text,
		noteBorderColor: tokens.border,
	};
}

/** Missing/empty token values fall back per-key so one absent CSS variable never blanks a diagram. */
export function withTokenFallbacks(
	read: (name: string) => string,
	darkMode: boolean
): MermaidThemeTokens {
	const fb = darkMode ? FALLBACK_DARK : FALLBACK_LIGHT;
	const pick = (name: string, fallback: string): string => {
		const v = read(name).trim();
		return v.length > 0 ? v : fallback;
	};
	return {
		accent: pick('--color-accent', fb.accent),
		accentSubtle: pick('--color-accent-subtle', fb.accentSubtle),
		surface: pick('--color-surface', fb.surface),
		text: pick('--color-text', fb.text),
		textSecondary: pick('--color-text-secondary', fb.textSecondary),
		border: pick('--color-border', fb.border),
		fontFamily: pick('--font-sans', FALLBACK_FONT),
	};
}

/** True when the app renders dark — explicit `data-theme="dark"`, else OS preference. */
export function isDarkTheme(): boolean {
	if (typeof document === 'undefined') return false;
	const attr = document.documentElement.getAttribute('data-theme');
	if (attr === 'dark') return true;
	if (attr === 'light') return false;
	return (
		typeof window !== 'undefined' &&
		typeof window.matchMedia === 'function' &&
		window.matchMedia('(prefers-color-scheme: dark)').matches
	);
}

/**
 * Resolves a raw CSS color value to a computed rgb() via a probe element.
 * Custom-palette tokens are `color-mix(...)` expressions — unregistered custom
 * properties come back UNevaluated from getPropertyValue, and Mermaid's
 * khroma color math throws on such strings, breaking every diagram (critic
 * HOCH-1). Assigning to `style.color` and reading the computed style forces
 * full evaluation; syntax-invalid values leave the inline style empty and
 * fall back.
 */
let probeEl: HTMLElement | null = null;

function resolveCssColor(raw: string): string {
	const value = raw.trim();
	if (value.length === 0) return '';
	if (!probeEl) {
		probeEl = document.createElement('span');
		probeEl.setAttribute('aria-hidden', 'true');
		probeEl.style.position = 'absolute';
		probeEl.style.visibility = 'hidden';
		probeEl.style.pointerEvents = 'none';
		document.documentElement.appendChild(probeEl);
	}
	probeEl.style.color = '';
	probeEl.style.color = value;
	if (probeEl.style.color === '') return '';
	return getComputedStyle(probeEl).color || '';
}

/** Reads + fully resolves the current app theme tokens (browser only). */
function resolveCurrentTokens(): { tokens: MermaidThemeTokens; darkMode: boolean } {
	const darkMode = isDarkTheme();
	const style = getComputedStyle(document.documentElement);
	const tokens = withTokenFallbacks((name) => {
		const value = style.getPropertyValue(name);
		return name.startsWith('--color-') ? resolveCssColor(value) : value;
	}, darkMode);
	return { tokens, darkMode };
}

/** Reads the current app theme into Mermaid variables (browser only). */
export function currentMermaidThemeVariables(): Record<string, unknown> {
	const { tokens, darkMode } = resolveCurrentTokens();
	return buildMermaidThemeVariables(tokens, darkMode);
}

/**
 * Cache key for the current EFFECTIVE theme: brightness/palette attributes
 * plus the resolved token colors, so custom-palette anchor changes (inline
 * CSS variables, critic MITTEL-1) are detected too.
 */
export function currentThemeKey(): string {
	if (typeof document === 'undefined') return 'ssr';
	const el = document.documentElement;
	const { tokens, darkMode } = resolveCurrentTokens();
	return [
		el.getAttribute('data-theme') ?? '',
		el.getAttribute('data-palette') ?? '',
		darkMode ? 'dark' : 'light',
		tokens.accent,
		tokens.accentSubtle,
		tokens.surface,
		tokens.text,
		tokens.textSecondary,
		tokens.border,
	].join('|');
}

type ThemeChangeCallback = () => void;
const callbacks = new Set<ThemeChangeCallback>();
let observer: MutationObserver | null = null;
let mediaQuery: MediaQueryList | null = null;
let lastNotifiedKey: string | null = null;

function notify(): void {
	// Same-value attribute writes and OS-scheme flips under an explicit theme
	// must not blank-flash every diagram (critic NIEDRIG-2): only fan out when
	// the effective theme actually changed.
	const key = currentThemeKey();
	if (key === lastNotifiedKey) return;
	lastNotifiedKey = key;
	for (const cb of callbacks) cb();
}

/**
 * Registers a callback fired when `data-theme`/`data-palette` (or the OS
 * scheme, for `system` users) changes. Returns an unsubscribe function; the
 * shared observer disconnects when the last subscriber leaves.
 */
export function onThemeChange(cb: ThemeChangeCallback): () => void {
	callbacks.add(cb);
	if (!observer && typeof MutationObserver !== 'undefined') {
		lastNotifiedKey = currentThemeKey();
		observer = new MutationObserver(notify);
		// 'style' included: the custom palette writes its anchor colors as
		// inline CSS variables on <html> (critic MITTEL-1).
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['data-theme', 'data-palette', 'style'],
		});
	}
	if (!mediaQuery && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
		mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
		mediaQuery.addEventListener('change', notify);
	}
	return () => {
		callbacks.delete(cb);
		if (callbacks.size === 0) {
			observer?.disconnect();
			observer = null;
			mediaQuery?.removeEventListener('change', notify);
			mediaQuery = null;
		}
	};
}
