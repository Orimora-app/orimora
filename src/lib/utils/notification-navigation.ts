import { goto } from '$app/navigation';
import { page } from '$app/stores';
import { get } from 'svelte/store';
import { logger } from '$lib/logger';

/**
 * Navigates to a notification's target and handles the same-route edge
 * case: when the target path equals the current path and only a hash
 * anchor changes, SvelteKit in Svelte 5 does not scroll reliably. In that
 * case we locate the target element ourselves and scroll to it explicitly
 * – otherwise the click behaves like a no-op.
 *
 * Accepts absolute paths (e.g. "/home#achievements") or plain hash links
 * ("#foo"). External URLs are passed through to goto().
 */
export async function navigateToNotification(url: string): Promise<void> {
	if (!url) return;

	try {
		const currentUrl = get(page).url;
		let targetPath = url;
		let targetHash = '';

		const hashIdx = url.indexOf('#');
		if (hashIdx >= 0) {
			targetPath = url.slice(0, hashIdx) || currentUrl.pathname;
			targetHash = url.slice(hashIdx);
		}

		const isSameRoute = targetPath === currentUrl.pathname;

		await goto(url);

		// SvelteKit does not scroll reliably for pure hash navigation on the
		// same route – explicit fallback. We wait one tick so that any markup
		// that just mounted (e.g. reactive sections) is in the DOM.
		if (isSameRoute && targetHash) {
			const id = targetHash.slice(1);
			if (id) {
				queueMicrotask(() => {
					const el = document.getElementById(id);
					if (el) {
						el.scrollIntoView({ behavior: 'smooth', block: 'start' });
					}
				});
			}
		}
	} catch (err) {
		// goto can throw in race situations (e.g. a simultaneous invalidate) –
		// we fall back to a hard navigation fallback, so that the click never
		// ends up as a no-op.
		const errorMessage = err instanceof Error ? err.message : String(err);
		logger.error('[notification-navigation] goto failed', { url, errorMessage });
		window.location.assign(url);
	}
}
