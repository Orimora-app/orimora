/**
 * The Content-Security-Policy of the app. Lives in its own module so the Vite
 * config and the test that pins `frame-src` to the embed allowlist read the
 * same object.
 */
export const csp = {
	mode: 'nonce',
	directives: {
		'default-src': ['self'],
		'script-src': ['self'],
		'style-src': ['self', 'unsafe-inline'],
		'img-src': ['self', 'data:', 'blob:'],
		'font-src': ['self', 'data:'],
		'connect-src': ['self', 'ws:', 'wss:'],
		'media-src': ['self', 'blob:'],
		// Block embeds render a real <iframe>, so 'none' made the whole
		// feature dead on arrival. These are exactly the origins
		// `resolveEmbedUrl` can produce (EMBED_FRAME_ORIGINS); the
		// allowlist stays the primary control, this is the second layer.
		'frame-src': [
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
		],
		'frame-ancestors': ['none'],
		'base-uri': ['self'],
		'form-action': ['self'],
	},
} as const satisfies import('@sveltejs/kit/vite').Config['csp'];
