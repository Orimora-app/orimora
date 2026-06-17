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
	} catch (_) {}
})();
