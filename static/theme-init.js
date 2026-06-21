(function () {
	try {
		var m = localStorage.getItem('kb-theme');
		var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
		var resolved;
		if (m === 'light' || m === 'dark') {
			resolved = m;
		} else {
			// 'system', missing, or legacy value → follow OS
			resolved = prefersDark ? 'dark' : 'light';
		}
		document.documentElement.dataset.theme = resolved;

		// Palette (tint axis), independent of light/dark. Neutral / missing → no
		// attribute, so the stock tokens apply. Kept in sync with paletteAttr() in
		// src/lib/types/theme-palette.ts.
		var p = localStorage.getItem('kb-palette');
		if (p === 'warm' || p === 'cool' || p === 'custom') {
			document.documentElement.dataset.palette = p;
		}
	} catch {}
})();
