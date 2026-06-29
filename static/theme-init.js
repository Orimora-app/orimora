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
		// attribute, so the stock tokens apply.
		//
		// Drift-safe: apply ANY stored non-neutral palette instead of a hardcoded
		// allow-list, so new palettes (e.g. 'orimora') work pre-paint without
		// updating this script — the previous whitelist silently dropped 'orimora'
		// and caused a palette FOUC. The shape check just guards against a bogus
		// stored value producing a junk attribute; an unknown palette simply has no
		// matching [data-palette='…'] rules and falls back to the stock tokens.
		var p = localStorage.getItem('kb-palette');
		if (p && p !== 'neutral' && /^[a-z][a-z0-9-]*$/.test(p)) {
			document.documentElement.dataset.palette = p;
		}

		// Custom palette: set the two anchor vars before paint so the derived
		// tokens resolve with no flash. Kept in sync with customColorsToVars().
		if (p === 'custom') {
			var hex = /^#[0-9a-fA-F]{6}$/;
			var cb = localStorage.getItem('kb-custom-bg');
			var ct = localStorage.getItem('kb-custom-text');
			if (cb && hex.test(cb)) document.documentElement.style.setProperty('--custom-bg', cb);
			if (ct && hex.test(ct)) document.documentElement.style.setProperty('--custom-text', ct);
		}
	} catch {}
})();
