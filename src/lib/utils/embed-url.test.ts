import { describe, it, expect } from 'vitest';
import { resolveEmbedUrl, EMBED_FRAME_ORIGINS } from './embed-url';

describe('resolveEmbedUrl', () => {
	it('resolves watch URL to nocookie embed', () => {
		const r = resolveEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.src).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
		}
	});

	it('resolves youtu.be', () => {
		const r = resolveEmbedUrl('https://youtu.be/dQw4w9WgXcQ');
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.src).toContain('youtube-nocookie.com/embed/dQw4w9WgXcQ');
		}
	});

	it('resolves shorts', () => {
		const r = resolveEmbedUrl('https://youtube.com/shorts/dQw4w9WgXcQ');
		expect(r.ok).toBe(true);
	});

	it('resolves vimeo', () => {
		const r = resolveEmbedUrl('https://vimeo.com/123456789');
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.src).toBe('https://player.vimeo.com/video/123456789');
		}
	});

	it('accepts figma embed only', () => {
		expect(resolveEmbedUrl('https://www.figma.com/file/abc').ok).toBe(false);
		const r = resolveEmbedUrl(
			'https://www.figma.com/embed?embed_host=share&url=https%3A%2F%2Fwww.figma.com%2Fdesign%2Fx'
		);
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.src).toContain('figma.com/embed');
		}
	});

	it('rejects http and arbitrary hosts', () => {
		expect(resolveEmbedUrl('http://youtube.com/watch?v=dQw4w9WgXcQ').ok).toBe(false);
		expect(resolveEmbedUrl('https://evil.com/embed/youtube.com').ok).toBe(false);
	});
});

/**
 * The allowlist and the CSP are two layers of the same rule. If they drift, one
 * of two silent failures follows: an origin the resolver produces is blocked by
 * the browser (the embed feature was dead this way until 2026-09-11, because
 * `frame-src` was `'none'`), or the CSP allows an origin the resolver no longer
 * uses. Both are caught here.
 */
describe('embed allowlist and CSP frame-src stay in sync', () => {
	/** Every provider form `resolveEmbedUrl` accepts, one per return path. */
	const ACCEPTED_INPUTS = [
		'https://youtu.be/dQw4w9WgXcQ',
		'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
		'https://youtube.com/embed/dQw4w9WgXcQ',
		'https://m.youtube.com/shorts/dQw4w9WgXcQ',
		'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
		'https://vimeo.com/123456789',
		'https://vimeo.com/channels/staffpicks/123456789',
		'https://player.vimeo.com/video/123456789',
		'https://www.figma.com/embed?embed_host=share&url=x',
		'https://figma.com/embed?url=x',
		'https://embed.figma.com/design/abc/embed',
		'https://www.loom.com/share/e5b8c04bca094dd8a5507925ab887002',
		'https://www.loom.com/embed/e5b8c04bca094dd8a5507925ab887002',
		'https://miro.com/app/board/o9J_kkQxX78=/',
		'https://miro.com/app/live-embed/o9J_kkQxX78=/',
		'https://open.spotify.com/track/7makk4oTQel546B0PZlDM5',
		'https://open.spotify.com/episode/7makk4oTQel546B0PZlDM5?si=abc',
		'https://codepen.io/chriscoyier/pen/gfdDuabc',
		'https://docs.google.com/presentation/d/e/2PACX-1vRW5/embed',
		'https://docs.google.com/document/d/abc123/preview',
		'https://docs.google.com/spreadsheets/d/e/2PACX-1abc/pubhtml',
		'https://www.canva.com/design/DACHZTlgWkU/view',
	];

	it('never resolves to an origin outside EMBED_FRAME_ORIGINS', () => {
		for (const input of ACCEPTED_INPUTS) {
			const r = resolveEmbedUrl(input);
			expect(r.ok, input).toBe(true);
			if (!r.ok) continue;
			expect(EMBED_FRAME_ORIGINS, input).toContain(new URL(r.src).origin);
		}
	});

	it('lists no origin the resolver cannot actually produce', () => {
		const produced = new Set(
			ACCEPTED_INPUTS.map((i) => resolveEmbedUrl(i)).flatMap((r) =>
				r.ok ? [new URL(r.src).origin] : []
			)
		);
		expect([...EMBED_FRAME_ORIGINS].sort()).toEqual([...produced].sort());
	});

	it('the CSP frame-src directive matches EMBED_FRAME_ORIGINS exactly', async () => {
		const config = (await import('../../../svelte.config.js')).default;
		const frameSrc = config.kit?.csp?.directives?.['frame-src'];
		// `'none'` here silently kills every embed in the app.
		expect(frameSrc).not.toContain('none');
		expect([...(frameSrc ?? [])].sort()).toEqual([...EMBED_FRAME_ORIGINS].sort());
	});
});

describe('resolveEmbedUrl — providers added 2026-09-11', () => {
	const REWRITES: ReadonlyArray<[string, string]> = [
		[
			'https://www.loom.com/share/e5b8c04bca094dd8a5507925ab887002',
			'https://www.loom.com/embed/e5b8c04bca094dd8a5507925ab887002',
		],
		[
			'https://miro.com/app/board/o9J_kkQxX78=/?autoplay=true',
			'https://miro.com/app/live-embed/o9J_kkQxX78=',
		],
		[
			'https://open.spotify.com/track/7makk4oTQel546B0PZlDM5?si=x',
			'https://open.spotify.com/embed/track/7makk4oTQel546B0PZlDM5',
		],
		[
			'https://codepen.io/chriscoyier/pen/gfdDuabc',
			'https://codepen.io/chriscoyier/embed/gfdDuabc',
		],
		[
			'https://www.canva.com/design/DACHZTlgWkU/view',
			'https://www.canva.com/design/DACHZTlgWkU/view?embed',
		],
	];

	it.each(REWRITES)('rewrites %s to the documented embed form', (input, expected) => {
		const r = resolveEmbedUrl(input);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.src).toBe(expected);
	});

	it('passes a published Google URL through unchanged', () => {
		const url = 'https://docs.google.com/presentation/d/e/2PACX-1vRW5/embed';
		const r = resolveEmbedUrl(url);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.src).toBe(url);
	});

	const REJECTED = [
		// Not the published/preview form — Google refuses to frame these.
		'https://docs.google.com/document/d/abc123/edit',
		'https://docs.google.com/presentation/d/abc/edit#slide=id.p',
		// Provider host, but not a resource we know how to frame.
		'https://miro.com/app/dashboard/',
		'https://codepen.io/chriscoyier',
		'https://open.spotify.com/user/someone',
		'https://www.canva.com/templates/',
		// Wrong id shapes.
		'https://www.loom.com/share/not-a-hex-id',
		'https://open.spotify.com/track/tooshort',
		// Lookalike hosts must not slip through the allowlist.
		'https://loom.com.evil.example/share/e5b8c04bca094dd8a5507925ab887002',
		'https://notcodepen.io/a/pen/b',
		'https://docs.google.com.evil.example/document/d/x/preview',
	];

	it.each(REJECTED)('rejects %s', (input) => {
		expect(resolveEmbedUrl(input).ok).toBe(false);
	});

	it('still refuses plain http for every provider', () => {
		for (const u of [
			'http://www.loom.com/share/e5b8c04bca094dd8a5507925ab887002',
			'http://open.spotify.com/track/7makk4oTQel546B0PZlDM5',
		]) {
			expect(resolveEmbedUrl(u).ok, u).toBe(false);
		}
	});
});
