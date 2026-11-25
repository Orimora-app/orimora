/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

/**
 * Orimora Service Worker — Stage 1 PWA shell + Web Push receiver.
 *
 * Caching strategy is intentionally conservative:
 *   - Pre-cache the SvelteKit build manifest + static files
 *   - Cache-first for hashed `/_app/` build assets, /icons/, fonts (immutable)
 *   - Network-first for HTML navigation (so the user always sees fresh app)
 *   - Pass-through for everything else (API, /uploads/, websocket, SSE)
 *
 * No "offline page" yet — the user explicitly chose to skip the full
 * offline mode. If a navigation fails offline, the browser shows its
 * native offline UI; we do not interfere.
 *
 * Push handler decodes the JSON payload sent by services/web-push.ts and
 * forwards it to the system notification UI. Click handler tries to
 * focus an existing tab and falls back to opening a new one.
 */
import { version } from '$app/env';
import { assets, immutable } from '$app/manifest';
import { asset } from '$app/paths';

const sw = self as unknown as ServiceWorkerGlobalScope;

const CACHE = `orimora-cache-${version}`;
// `immutable` paths are meant for `cache.add` as they are; static files go
// through `asset()` so a configured base path is applied.
const ASSETS = [
	...immutable.map((entry) => entry.path),
	...assets.map((entry) => asset(entry.path)),
];

// ── Install: pre-cache shell ─────────────────────────────────────────────────
sw.addEventListener('install', (event) => {
	event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});

// ── Activate: drop old caches ────────────────────────────────────────────────
sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) {
				if (key !== CACHE) await caches.delete(key);
			}
			await sw.clients.claim();
		})()
	);
});

function isHashedAsset(pathname: string): boolean {
	return (
		pathname.startsWith('/_app/') ||
		pathname.startsWith('/icons/') ||
		pathname.startsWith('/fonts/')
	);
}

function isNavigationRequest(req: Request): boolean {
	return req.mode === 'navigate' || req.headers.get('accept')?.includes('text/html') === true;
}

function isPassThrough(url: URL, req: Request): boolean {
	if (url.pathname.startsWith('/api/')) return true;
	if (url.pathname.startsWith('/uploads/')) return true;
	if (url.pathname.startsWith('/auth/')) return true;
	if (req.method !== 'GET') return true;
	return false;
}

// ── Fetch: route by request type ────────────────────────────────────────────
sw.addEventListener('fetch', (event) => {
	const req = event.request;
	const url = new URL(req.url);

	if (url.origin !== sw.location.origin) return;
	if (isPassThrough(url, req)) return;

	if (isHashedAsset(url.pathname)) {
		event.respondWith(caches.match(req).then((cached) => cached ?? fetch(req)));
		return;
	}

	if (isNavigationRequest(req)) {
		event.respondWith(
			fetch(req).catch(() => caches.match(req).then((c) => c ?? Response.error()))
		);
		return;
	}
});

// ── Push: render system notification ────────────────────────────────────────
interface PushPayload {
	title: string;
	body: string;
	url?: string;
	icon?: string;
	tag?: string;
	notificationId?: string;
}

sw.addEventListener('push', (event) => {
	const data = parsePushPayload(event.data);
	if (!data) return;

	event.waitUntil(
		sw.registration.showNotification(data.title, {
			body: data.body,
			icon: data.icon ?? '/icons/icon.svg',
			badge: '/icons/icon.svg',
			tag: data.tag,
			data: { url: data.url, notificationId: data.notificationId },
		})
	);
});

function parsePushPayload(data: PushMessageData | null): PushPayload | null {
	if (!data) return null;
	try {
		const parsed = data.json() as Partial<PushPayload>;
		if (typeof parsed?.title !== 'string' || typeof parsed?.body !== 'string') return null;
		return parsed as PushPayload;
	} catch {
		return null;
	}
}

// ── Notification click: focus existing tab or open new ──────────────────────
sw.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const target = (event.notification.data as { url?: string } | undefined)?.url ?? '/';

	event.waitUntil(
		(async () => {
			const all = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
			for (const client of all) {
				try {
					const u = new URL(client.url);
					if (u.origin === sw.location.origin) {
						await client.focus();
						if ('navigate' in client && typeof target === 'string') {
							await client.navigate(target).catch(() => undefined);
						}
						return;
					}
				} catch {
					// ignore malformed client URLs
				}
			}
			if (typeof target === 'string') {
				await sw.clients.openWindow(target);
			}
		})()
	);
});
