/**
 * Resolves user-pasted media URLs to a safe HTTPS iframe `src` for the editor embed block.
 * Only explicit allowlisted providers (no arbitrary iframes).
 */

/**
 * Every origin `resolveEmbedUrl` can return, and therefore the exact set the CSP
 * `frame-src` directive must allow. Keep in sync with `svelte.config.js` — the
 * test in `embed-url.test.ts` fails if the two drift apart.
 *
 * Three Figma origins because the provider check strips `www.` before matching
 * but the resolved src keeps the host the user pasted.
 */
export const EMBED_FRAME_ORIGINS: readonly string[] = [
	'https://www.youtube-nocookie.com',
	'https://player.vimeo.com',
	'https://embed.figma.com',
	'https://www.figma.com',
	'https://figma.com',
];

const YOUTUBE_ID = /^[\w-]{11}$/;
const VIMEO_ID = /^\d+$/;

export type ResolvedEmbed =
	{ ok: true; src: string; title: string } | { ok: false; reason: string };

function normalizeHost(hostname: string): string {
	return hostname.replace(/^www\./, '').toLowerCase();
}

/**
 * Parses a line of user input into a canonical embed iframe URL.
 */
export function resolveEmbedUrl(input: string): ResolvedEmbed {
	const trimmed = input.trim();
	if (!trimmed) {
		return { ok: false, reason: 'Empty URL' };
	}

	const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		return { ok: false, reason: 'Invalid URL' };
	}

	if (url.protocol !== 'https:') {
		return { ok: false, reason: 'HTTPS only' };
	}

	const host = normalizeHost(url.hostname);

	// youtu.be/<id>
	if (host === 'youtu.be') {
		const id = url.pathname.split('/').filter(Boolean)[0] ?? '';
		if (!YOUTUBE_ID.test(id)) {
			return { ok: false, reason: 'Invalid YouTube link' };
		}
		return {
			ok: true,
			src: `https://www.youtube-nocookie.com/embed/${id}`,
			title: 'YouTube video',
		};
	}

	// youtube.com/...
	if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'm.youtube.com') {
		if (url.pathname.startsWith('/embed/')) {
			const id = url.pathname.slice('/embed/'.length).split('/')[0] ?? '';
			if (!YOUTUBE_ID.test(id)) {
				return { ok: false, reason: 'Invalid YouTube embed URL' };
			}
			return {
				ok: true,
				src: `https://www.youtube-nocookie.com/embed/${id}`,
				title: 'YouTube video',
			};
		}
		if (url.pathname.startsWith('/shorts/')) {
			const id = url.pathname.slice('/shorts/'.length).split('/')[0] ?? '';
			if (!YOUTUBE_ID.test(id)) {
				return { ok: false, reason: 'Invalid YouTube Shorts link' };
			}
			return {
				ok: true,
				src: `https://www.youtube-nocookie.com/embed/${id}`,
				title: 'YouTube video',
			};
		}
		const v = url.searchParams.get('v');
		if (v && YOUTUBE_ID.test(v)) {
			return {
				ok: true,
				src: `https://www.youtube-nocookie.com/embed/${v}`,
				title: 'YouTube video',
			};
		}
		return { ok: false, reason: 'Not a supported YouTube URL' };
	}

	// vimeo.com/<id> or vimeo.com/channels/.../<id>
	if (host === 'vimeo.com' || host === 'player.vimeo.com') {
		if (host === 'player.vimeo.com' && url.pathname.startsWith('/video/')) {
			const id = url.pathname.slice('/video/'.length).split('/')[0] ?? '';
			if (!VIMEO_ID.test(id)) {
				return { ok: false, reason: 'Invalid Vimeo player URL' };
			}
			return { ok: true, src: `https://player.vimeo.com/video/${id}`, title: 'Vimeo video' };
		}
		const parts = url.pathname.split('/').filter(Boolean);
		const id = parts[parts.length - 1] ?? '';
		if (!VIMEO_ID.test(id)) {
			return { ok: false, reason: 'Use a Vimeo video URL (vimeo.com/123456789)' };
		}
		return { ok: true, src: `https://player.vimeo.com/video/${id}`, title: 'Vimeo video' };
	}

	// Figma: only explicit embed URLs
	if (host === 'figma.com' || host === 'embed.figma.com') {
		if (url.pathname.includes('/embed')) {
			return { ok: true, src: url.toString(), title: 'Figma embed' };
		}
		return {
			ok: false,
			reason: 'Use Figma Share → “Get embed code” and paste the embed URL',
		};
	}

	return {
		ok: false,
		reason: 'Unsupported link. Use YouTube, Vimeo, or a Figma embed URL.',
	};
}
