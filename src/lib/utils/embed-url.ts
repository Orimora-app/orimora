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
	'https://www.loom.com',
	'https://miro.com',
	'https://open.spotify.com',
	'https://codepen.io',
	'https://docs.google.com',
	'https://www.canva.com',
];

/**
 * Provider names for the slash-command entry — kept here so the command menu
 * and the resolver cannot disagree about what is actually supported.
 */
export const EMBED_PROVIDERS: readonly string[] = [
	'youtube',
	'vimeo',
	'loom',
	'miro',
	'spotify',
	'codepen',
	'figma',
	'canva',
	'google',
];

const YOUTUBE_ID = /^[\w-]{11}$/;
const VIMEO_ID = /^\d+$/;
const LOOM_ID = /^[0-9a-f]{32}$/i;

export type ResolvedEmbed =
	{ ok: true; src: string; title: string } | { ok: false; reason: string };

function normalizeHost(hostname: string): string {
	return hostname.replace(/^www\./, '').toLowerCase();
}

/**
 * Normalizes pasted input to an https URL, adding the scheme when the user left
 * it off. Returns null for anything that is not valid https — shared by the
 * embed resolver and the link-card fallback so both accept the same input.
 */
export function toHttpsUrl(input: string): URL | null {
	const trimmed = input.trim();
	if (!trimmed) return null;
	const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
	try {
		const url = new URL(withScheme);
		return url.protocol === 'https:' ? url : null;
	} catch {
		return null;
	}
}

/**
 * Parses a line of user input into a canonical embed iframe URL.
 */
export function resolveEmbedUrl(input: string): ResolvedEmbed {
	const url = toHttpsUrl(input);
	if (!url) {
		return { ok: false, reason: input.trim() ? 'Enter a valid https:// URL' : 'Empty URL' };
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

	// Loom: /share/<id> is what the share button copies, /embed/<id> is the
	// documented iframe form. Ids are 32 hex characters.
	if (host === 'loom.com') {
		const parts = url.pathname.split('/').filter(Boolean);
		const id = parts[parts.length - 1] ?? '';
		if (!LOOM_ID.test(id)) {
			return { ok: false, reason: 'Use a Loom share link (loom.com/share/…)' };
		}
		return { ok: true, src: `https://www.loom.com/embed/${id}`, title: 'Loom video' };
	}

	// Miro: /app/board/<id> → the documented /app/live-embed/<id>. Board ids are
	// URL-safe base64 and routinely end in '='.
	if (host === 'miro.com') {
		const match = /^\/app\/(?:board|live-embed)\/([A-Za-z0-9_=-]+)/.exec(url.pathname);
		if (!match) {
			return { ok: false, reason: 'Use a Miro board URL (miro.com/app/board/…)' };
		}
		return {
			ok: true,
			src: `https://miro.com/app/live-embed/${match[1]}`,
			title: 'Miro board',
		};
	}

	// Spotify: /<type>/<id> → /embed/<type>/<id>. Ids are 22 base62 characters.
	if (host === 'open.spotify.com') {
		const match =
			/^\/(?:embed\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]{22})/.exec(
				url.pathname
			);
		if (!match) {
			return {
				ok: false,
				reason: 'Use a Spotify track, album, playlist, show or episode link',
			};
		}
		return {
			ok: true,
			src: `https://open.spotify.com/embed/${match[1]}/${match[2]}`,
			title: 'Spotify',
		};
	}

	// CodePen: the script-free embed is the same URL with /pen/ swapped for
	// /embed/. The JS embed needs an extra <script>, which we will not inject.
	if (host === 'codepen.io') {
		const match = /^\/([A-Za-z0-9_-]+)\/(?:pen|embed|details|full)\/([A-Za-z0-9]+)/.exec(
			url.pathname
		);
		if (!match) {
			return { ok: false, reason: 'Use a CodePen pen URL (codepen.io/user/pen/…)' };
		}
		return {
			ok: true,
			src: `https://codepen.io/${match[1]}/embed/${match[2]}`,
			title: 'CodePen',
		};
	}

	// Google Docs/Slides/Sheets/Forms: only the published or preview forms are
	// frameable at all, so require one of those endings rather than guessing.
	if (host === 'docs.google.com') {
		const okPath =
			/^\/(?:presentation|document|spreadsheets|forms)\/d\//.test(url.pathname) &&
			/\/(?:embed|preview|pub|pubhtml|viewform)$/.test(url.pathname);
		if (!okPath) {
			return {
				ok: false,
				reason: 'Use File → Share → Publish to the web and paste the embed URL',
			};
		}
		return { ok: true, src: url.toString(), title: 'Google document' };
	}

	// Canva: a /view page only renders in a frame with the ?embed parameter.
	if (host === 'canva.com') {
		const match = /^\/design\/([A-Za-z0-9_-]+)\//.exec(url.pathname);
		if (!match) {
			return { ok: false, reason: 'Use a Canva design share link (canva.com/design/…)' };
		}
		return {
			ok: true,
			src: `https://www.canva.com/design/${match[1]}/view?embed`,
			title: 'Canva design',
		};
	}

	return {
		ok: false,
		reason: 'Unsupported link. Use YouTube, Vimeo, Loom, Miro, Spotify, CodePen, Canva, Google Docs or a Figma embed URL.',
	};
}
