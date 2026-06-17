import { describe, it, expect } from 'vitest';
import { resolveEmbedUrl } from './embed-url';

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
