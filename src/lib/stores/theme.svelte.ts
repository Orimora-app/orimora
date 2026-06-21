import { type Palette, PALETTES, DEFAULT_PALETTE, paletteAttr } from '$lib/types/theme-palette';

const STORAGE_KEY = 'kb-theme';
const STORAGE_KEY_PALETTE = 'kb-palette';

export type ThemeMode = 'system' | 'light' | 'dark';
type EffectiveTheme = 'light' | 'dark';

function parseServerThemePref(preferences: unknown): ThemeMode | null {
	if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) return null;
	const t = (preferences as Record<string, unknown>).theme;
	if (t === 'light' || t === 'dark' || t === 'system') return t;
	return null;
}

function parseServerPalettePref(preferences: unknown): Palette | null {
	if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) return null;
	const p = (preferences as Record<string, unknown>).palette;
	return PALETTES.includes(p as Palette) ? (p as Palette) : null;
}

function readSystemPrefersDark(): boolean {
	if (typeof window === 'undefined') return false;
	return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function createThemeStore() {
	let mode = $state<ThemeMode>('system');
	let effective = $state<EffectiveTheme>('light');
	let palette = $state<Palette>(DEFAULT_PALETTE);
	let systemListenerAttached = false;
	/** Ensures we read localStorage only once per SPA session (before server sync). */
	let bootstrappedFromStorage = false;

	function applyEffective(next: EffectiveTheme) {
		effective = next;
		if (typeof document !== 'undefined') {
			document.documentElement.dataset.theme = next;
		}
	}

	function applyPalette(next: Palette) {
		palette = next;
		if (typeof document === 'undefined') return;
		const attr = paletteAttr(next);
		if (attr) document.documentElement.dataset.palette = attr;
		else delete document.documentElement.dataset.palette;
	}

	function persistPalette() {
		try {
			localStorage.setItem(STORAGE_KEY_PALETTE, palette);
		} catch {
			// localStorage unavailable
		}
	}

	function readStoredPalette(): Palette | null {
		if (typeof window === 'undefined') return null;
		try {
			const s = localStorage.getItem(STORAGE_KEY_PALETTE);
			if (PALETTES.includes(s as Palette)) return s as Palette;
		} catch {
			// localStorage unavailable
		}
		return null;
	}

	function syncEffectiveFromMode() {
		if (mode === 'light') applyEffective('light');
		else if (mode === 'dark') applyEffective('dark');
		else applyEffective(readSystemPrefersDark() ? 'dark' : 'light');
	}

	function persistMode() {
		try {
			localStorage.setItem(STORAGE_KEY, mode);
		} catch {
			// localStorage unavailable (SSR, incognito with full storage, or privacy restrictions)
		}
	}

	function readStoredMode(): ThemeMode | null {
		if (typeof window === 'undefined') return null;
		try {
			const s = localStorage.getItem(STORAGE_KEY);
			if (s === 'light' || s === 'dark' || s === 'system') return s;
		} catch {
			// localStorage unavailable
		}
		return null;
	}

	function attachSystemListener(): void {
		if (typeof window === 'undefined' || systemListenerAttached) return;
		systemListenerAttached = true;
		const mq = window.matchMedia('(prefers-color-scheme: dark)');
		mq.addEventListener('change', () => {
			if (mode === 'system') {
				applyEffective(mq.matches ? 'dark' : 'light');
			}
		});
	}

	/**
	 * Read `kb-theme` from localStorage once per session and apply it.
	 * Call this before `syncFromServer` so server logic sees the real stored value.
	 */
	function bootstrapFromStorageOnce() {
		if (typeof window === 'undefined' || bootstrappedFromStorage) return;
		bootstrappedFromStorage = true;

		let next: ThemeMode = 'system';
		try {
			const stored = localStorage.getItem(STORAGE_KEY);
			if (stored === 'light' || stored === 'dark' || stored === 'system') {
				next = stored;
			}
		} catch {
			// localStorage unavailable
		}
		mode = next;
		syncEffectiveFromMode();
		persistMode();
		attachSystemListener();

		applyPalette(readStoredPalette() ?? DEFAULT_PALETTE);
	}

	/**
	 * @deprecated Use `bootstrapFromStorageOnce` via layout $effect; kept for compatibility.
	 */
	function init() {
		bootstrapFromStorageOnce();
	}

	/**
	 * Merge account theme preference into in-memory mode.
	 * Never writes to localStorage — only `cycle`, `set`, and bootstrap persist `kb-theme`.
	 * If the user chose explicit Light/Dark in the top bar (stored value), keep it and ignore profile.
	 */
	function syncFromServer(preferences: unknown) {
		if (typeof window === 'undefined') return;

		// Palette: a value chosen on THIS device (localStorage) wins; otherwise
		// fall back to the account preference. No "system" concept for the tint.
		const palettePref = parseServerPalettePref(preferences);
		if (palettePref !== null) {
			applyPalette(readStoredPalette() ?? palettePref);
		}

		const pref = parseServerThemePref(preferences);
		if (pref === null) return;

		const stored = readStoredMode();

		if (stored === 'light' || stored === 'dark') {
			mode = stored;
			syncEffectiveFromMode();
			attachSystemListener();
			return;
		}

		mode = pref;
		syncEffectiveFromMode();
		attachSystemListener();
	}

	function cycle() {
		const order: ThemeMode[] = ['system', 'light', 'dark'];
		const idx = order.indexOf(mode);
		// Modulo-bounded into a known-non-empty literal — narrow with `!`.
		mode = order[(idx + 1) % order.length]!;
		persistMode();
		syncEffectiveFromMode();
		attachSystemListener();
	}

	function set(next: ThemeMode) {
		mode = next;
		persistMode();
		syncEffectiveFromMode();
		attachSystemListener();
	}

	function setPalette(next: Palette) {
		applyPalette(next);
		persistPalette();
	}

	return {
		get mode() {
			return mode;
		},
		get effective() {
			return effective;
		},
		get current() {
			return effective;
		},
		get palette() {
			return palette;
		},
		init,
		bootstrapFromStorageOnce,
		syncFromServer,
		cycle,
		set,
		setPalette,
	};
}

export const theme = createThemeStore();
