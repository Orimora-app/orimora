import { goto } from '$app/navigation';
import { page } from '$app/stores';
import { get } from 'svelte/store';
import { logger } from '$lib/logger';

/**
 * Navigiert zum Ziel einer Benachrichtigung und kümmert sich um den
 * Same-Route-Edge-Case: wenn der Zielpfad dem aktuellen Pfad entspricht
 * und nur ein Hash-Anker wechselt, scrollt SvelteKit in Svelte 5 nicht
 * zuverlässig. In diesem Fall suchen wir das Target-Element selbst und
 * scrollen explizit hin – sonst wirkt der Klick wie ein No-Op.
 *
 * Akzeptiert absolute Pfade (z. B. "/home#achievements") oder reine
 * Hash-Links ("#foo"). Externe URLs werden an goto() weitergereicht.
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

		// SvelteKit scrollt bei reiner Hash-Navigation auf derselben Route
		// nicht zuverlässig – expliziter Fallback. Wir warten einen Tick,
		// damit eventuell gerade gemountetes Markup (z. B. reaktive Sections)
		// im DOM liegt.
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
		// goto kann in Rennsituationen (z. B. simultanes invalidate) werfen –
		// wir fallen auf einen harten Navigation-Fallback zurück, damit der
		// Klick nie als No-Op endet.
		const errorMessage = err instanceof Error ? err.message : String(err);
		logger.error('[notification-navigation] goto failed', { url, errorMessage });
		window.location.assign(url);
	}
}
