import { describe, it, expect } from 'vitest';
import { looksLikeMarkdownBlock } from './markdown-paste';

describe('looksLikeMarkdownBlock (paste-conversion gate)', () => {
	describe('converts (true)', () => {
		it('full markdown document (heading + list + table)', () => {
			const md =
				'# Title\n\nIntro text.\n\n- item one\n- item two\n\n| a | b |\n| - | - |\n| 1 | 2 |\n';
			expect(looksLikeMarkdownBlock(md)).toBe(true);
		});

		it('a single code fence is unambiguous', () => {
			expect(looksLikeMarkdownBlock('```ts\nconst x = 1;\n```')).toBe(true);
			expect(looksLikeMarkdownBlock('~~~\nplain fence\n~~~')).toBe(true);
		});

		it('mermaid fence inside prose', () => {
			expect(
				looksLikeMarkdownBlock('Some intro\n\n```mermaid\nflowchart LR\nA-->B\n```')
			).toBe(true);
		});

		it('heading + list (two distinct signals)', () => {
			expect(looksLikeMarkdownBlock('## Notes\n\n1. first\n2. second')).toBe(true);
		});

		it('blockquote + link', () => {
			expect(
				looksLikeMarkdownBlock('> quoted line\n\nSee [docs](https://example.com/x).')
			).toBe(true);
		});
	});

	describe('stays raw (false)', () => {
		it('plain prose', () => {
			expect(
				looksLikeMarkdownBlock('Hello team,\nhere is the summary from the meeting.\nBest')
			).toBe(false);
		});

		it('single line (no newline) never converts', () => {
			expect(looksLikeMarkdownBlock('# not converted as a lone line')).toBe(false);
			expect(looksLikeMarkdownBlock('- also not')).toBe(false);
		});

		it('a lone heading with body prose (one signal only)', () => {
			expect(looksLikeMarkdownBlock('# Title\n\njust prose below, nothing else.')).toBe(
				false
			);
		});

		it('plain-text dash list without other signals', () => {
			expect(looksLikeMarkdownBlock('- milk\n- eggs\n- bread')).toBe(false);
		});

		it('chat message with an emoticon and a URL', () => {
			expect(
				looksLikeMarkdownBlock('ok cool :-)\nhttps://example.com/thing\nsee you at 5')
			).toBe(false);
		});

		it('address block', () => {
			expect(looksLikeMarkdownBlock('Muster GmbH\nMusterstraße 1\n12345 Berlin')).toBe(false);
		});

		it('CSV-ish lines', () => {
			expect(looksLikeMarkdownBlock('name,count\nfoo,1\nbar,2')).toBe(false);
		});

		it('code one-liner with a hash comment', () => {
			expect(looksLikeMarkdownBlock('# comment\necho hello')).toBe(false);
		});

		it('empty and whitespace-only', () => {
			expect(looksLikeMarkdownBlock('')).toBe(false);
			expect(looksLikeMarkdownBlock('  \n  ')).toBe(false);
		});
	});
});
