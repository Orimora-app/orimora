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
}

const FALLBACK_LIGHT: MermaidThemeTokens = {
	accent: '#0069db',
	accentSubtle: '#e8f0fe',
	surface: '#ffffff',
	text: '#1a1a1a',
	textSecondary: '#4a5568',
	border: '#e8ebed',
};

const FALLBACK_DARK: MermaidThemeTokens = {
	accent: '#3b82f6',
	accentSubtle: '#1e2b45',
	surface: '#1e2026',
	text: '#e5e7eb',
	textSecondary: '#9ca3af',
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
		fontFamily: 'inherit',
		fontSize: '14px',
		// Node fill + text + border
		primaryColor: tokens.accentSubtle,
		primaryTextColor: tokens.text,
		primaryBorderColor: tokens.accent,
		// Edges / arrows and their labels
		lineColor: tokens.textSecondary,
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

/** Reads the current app theme into Mermaid variables (browser only). */
export function currentMermaidThemeVariables(): Record<string, unknown> {
	const darkMode = isDarkTheme();
	const style = getComputedStyle(document.documentElement);
	const tokens = withTokenFallbacks((name) => style.getPropertyValue(name), darkMode);
	return buildMermaidThemeVariables(tokens, darkMode);
}

/**
 * Cache key for the current theme state: re-initializing Mermaid is only
 * needed when brightness or palette actually changed.
 */
export function currentThemeKey(): string {
	if (typeof document === 'undefined') return 'ssr';
	const el = document.documentElement;
	return `${el.getAttribute('data-theme') ?? ''}|${el.getAttribute('data-palette') ?? ''}|${isDarkTheme() ? 'dark' : 'light'}`;
}

type ThemeChangeCallback = () => void;
const callbacks = new Set<ThemeChangeCallback>();
let observer: MutationObserver | null = null;
let mediaQuery: MediaQueryList | null = null;

function notify(): void {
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
		observer = new MutationObserver(notify);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['data-theme', 'data-palette'],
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
