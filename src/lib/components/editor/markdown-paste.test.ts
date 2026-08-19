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

		it('heading + URL-style link', () => {
			expect(looksLikeMarkdownBlock('# Readme\n\nSee [docs](https://example.com/x).')).toBe(
				true
			);
		});

		it('task list under a heading', () => {
			expect(looksLikeMarkdownBlock('## Todo\n\n- [x] done\n- [ ] open')).toBe(true);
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

	// Critic-pass false-positive cases (audit doc §3, AP-B/C review F-4)
	describe('critic cases stay raw (false)', () => {
		it('a lone ~~~ divider line must not open a runaway code block', () => {
			expect(looksLikeMarkdownBlock('above the fold\n~~~~~~~~\nbelow the fold')).toBe(false);
			expect(looksLikeMarkdownBlock('part one\n```\npart two')).toBe(false);
		});

		it('curl -v style traces (asterisk bullets + > lines)', () => {
			expect(
				looksLikeMarkdownBlock(
					'* Connected to example.com\n* TLSv1.3 handshake\n> GET / HTTP/1.1\n> Host: example.com'
				)
			).toBe(false);
		});

		it('YAML/workflow config with # comments and - list items', () => {
			expect(
				looksLikeMarkdownBlock(
					'# deploy workflow\non: push\njobs:\n  build:\n    steps:\n      - uses: actions/checkout@v4\n      - run: yarn test'
				)
			).toBe(false);
		});

		it('python code with a # comment and an index-call expression', () => {
			expect(
				looksLikeMarkdownBlock('# dispatch\nhandlers[event.type](event)\nreturn result')
			).toBe(false);
		});

		it('email reply mixing a dash list with quoted lines', () => {
			expect(
				looksLikeMarkdownBlock('- Dienstag passt\n> Wann treffen wir uns?\n> Gruß')
			).toBe(false);
		});

		it('meeting notes mixing dashes with a numbered line', () => {
			expect(
				looksLikeMarkdownBlock('- Budget klären\n- Roadmap\n1. wichtigster Punkt zuerst')
			).toBe(false);
		});
	});
});
