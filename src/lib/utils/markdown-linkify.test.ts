import { describe, expect, it } from 'vitest';
import markdownit from 'markdown-it';
import { fuzzyLinks, MarkdownFuzzyLinks } from './markdown-linkify';
import { markdownToHtmlFragment } from './markdown';

function render(text: string): string {
	return markdownit({ linkify: true }).use(fuzzyLinks).renderInline(text);
}

describe('fuzzyLinks', () => {
	it('should link a www address without a scheme', () => {
		expect(render('see www.example.com now')).toContain(
			'<a href="http://www.example.com">www.example.com</a>'
		);
	});

	it('should link a bare domain', () => {
		expect(render('see example.com now')).toContain(
			'<a href="http://example.com">example.com</a>'
		);
	});

	it('should keep linking URLs with a scheme and e-mail addresses', () => {
		const html = render('https://example.com/a and team@example.com');

		expect(html).toContain('<a href="https://example.com/a">');
		expect(html).toContain('<a href="mailto:team@example.com">');
	});

	it('should leave words without a known top-level domain alone', () => {
		expect(render('open config.internalthing and e.g. this')).not.toContain('<a ');
	});

	it('should not link anything when linkify is off', () => {
		const html = markdownit({ linkify: false }).use(fuzzyLinks).renderInline('www.example.com');

		expect(html).not.toContain('<a ');
	});
});

describe('MarkdownFuzzyLinks', () => {
	it('should hand the plugin to the tiptap-markdown parser setup', () => {
		const storage = MarkdownFuzzyLinks.config.addStorage?.call({
			name: MarkdownFuzzyLinks.name,
			options: {},
			parent: undefined,
			editor: undefined as never,
			type: undefined as never,
		}) as { markdown: { parse: { setup: unknown } } };

		expect(storage.markdown.parse.setup).toBe(fuzzyLinks);
	});
});

describe('server Markdown rendering', () => {
	it('should link www addresses on import', () => {
		expect(markdownToHtmlFragment('Docs: www.example.com')).toContain(
			'href="http://www.example.com"'
		);
	});
});
