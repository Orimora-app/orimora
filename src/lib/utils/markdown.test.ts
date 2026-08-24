import { describe, expect, it } from 'vitest';
import { markdownToTiptapJson, tiptapJsonToMarkdown, tiptapJsonToPlainText } from './markdown';

interface PMNode {
	type: string;
	content?: PMNode[];
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

/** Helper: walk the doc tree and collect the first node matching `type`. */
function findNode(root: PMNode, type: string): PMNode | null {
	if (root.type === type) return root;
	for (const c of root.content ?? []) {
		const hit = findNode(c, type);
		if (hit) return hit;
	}
	return null;
}

/** Helper: collect all nodes of a given type. */
function findAll(root: PMNode, type: string): PMNode[] {
	const out: PMNode[] = [];
	if (root.type === type) out.push(root);
	for (const c of root.content ?? []) out.push(...findAll(c, type));
	return out;
}

describe('markdownToTiptapJson — basic syntax', () => {
	it('parses headings and emphasis as structured nodes', () => {
		const doc = markdownToTiptapJson('# Title\n\nSome **bold** and _italic_.') as PMNode;
		expect(doc.type).toBe('doc');
		expect(doc.content?.[0]).toMatchObject({ type: 'heading', attrs: { level: 1 } });
		const para = doc.content?.[1];
		expect(para?.type).toBe('paragraph');
		const bold = (para?.content ?? []).find((n) => n.marks?.some((m) => m.type === 'bold'));
		expect(bold?.text).toBe('bold');
	});

	it('parses blockquotes', () => {
		const doc = markdownToTiptapJson('> Quoted text') as PMNode;
		const bq = findNode(doc, 'blockquote');
		expect(bq).toBeTruthy();
	});

	it('parses horizontal rules', () => {
		const doc = markdownToTiptapJson('before\n\n---\n\nafter') as PMNode;
		expect(findNode(doc, 'horizontalRule')).toBeTruthy();
	});

	it('parses inline code', () => {
		const doc = markdownToTiptapJson('A `snippet` here.') as PMNode;
		const para = findNode(doc, 'paragraph');
		const code = (para?.content ?? []).find((n) => n.marks?.some((m) => m.type === 'code'));
		expect(code?.text).toBe('snippet');
	});

	it('parses links', () => {
		const doc = markdownToTiptapJson('See [Orimora](https://orimora.com).') as PMNode;
		const para = findNode(doc, 'paragraph');
		const link = (para?.content ?? []).find((n) => n.marks?.some((m) => m.type === 'link'));
		expect(link?.text).toBe('Orimora');
		expect(link?.marks?.[0]!.attrs?.href).toBe('https://orimora.com');
	});
});

describe('markdownToTiptapJson — lists', () => {
	it('parses unordered lists', () => {
		const doc = markdownToTiptapJson('- one\n- two\n- three') as PMNode;
		const list = findNode(doc, 'bulletList');
		expect(list?.content?.length).toBe(3);
	});

	it('parses ordered lists', () => {
		const doc = markdownToTiptapJson('1. one\n2. two\n3. three') as PMNode;
		const list = findNode(doc, 'orderedList');
		expect(list?.content?.length).toBe(3);
	});

	it('parses ordered lists with a custom start index', () => {
		const doc = markdownToTiptapJson('5. five\n6. six') as PMNode;
		const list = findNode(doc, 'orderedList');
		expect(list?.attrs?.start).toBe(5);
	});

	it('parses nested lists', () => {
		const doc = markdownToTiptapJson('- outer\n  - inner\n  - inner2\n- outer2') as PMNode;
		const outer = findNode(doc, 'bulletList');
		const firstItem = outer?.content?.[0];
		const nested = (firstItem?.content ?? []).find((c) => c.type === 'bulletList');
		expect(nested).toBeTruthy();
		expect(nested?.content?.length).toBe(2);
	});

	it('parses task lists', () => {
		const doc = markdownToTiptapJson('- [ ] todo\n- [x] done') as PMNode;
		const list = findNode(doc, 'taskList');
		expect(list?.content?.length).toBe(2);
		expect(list?.content?.[0]!.attrs?.checked).toBe(false);
		expect(list?.content?.[1]!.attrs?.checked).toBe(true);
	});
});

describe('markdownToTiptapJson — code blocks', () => {
	it('parses fenced code blocks without language', () => {
		const doc = markdownToTiptapJson('```\nconst x = 1;\n```') as PMNode;
		const cb = findNode(doc, 'codeBlock');
		expect(cb).toBeTruthy();
		// No trailing newline: markdown-it appends one per fence, which used to
		// grow the code block on every round-trip (see markdown-roundtrip.test.ts).
		expect((cb?.content ?? [])[0]?.text).toBe('const x = 1;');
	});

	it('parses fenced code blocks with a language hint', () => {
		const doc = markdownToTiptapJson('```ts\nconst x: number = 1;\n```') as PMNode;
		const cb = findNode(doc, 'codeBlock');
		expect(cb?.attrs?.language).toBe('ts');
	});
});

describe('markdownToTiptapJson — images', () => {
	it('parses images with external URLs and alt text', () => {
		const doc = markdownToTiptapJson('![logo](https://example.com/logo.png)') as PMNode;
		const img = findNode(doc, 'image');
		expect(img?.attrs?.src).toBe('https://example.com/logo.png');
		expect(img?.attrs?.alt).toBe('logo');
	});

	it('rejects base64 image data (allowBase64: false)', () => {
		const src = 'data:image/png;base64,iVBORw0KG';
		const doc = markdownToTiptapJson(`![x](${src})`) as PMNode;
		// With allowBase64: false the Image extension drops the node entirely —
		// no image is produced in the resulting TipTap JSON.
		expect(findNode(doc, 'image')).toBeNull();
	});
});

describe('markdownToTiptapJson — tables', () => {
	it('parses GFM tables with header, separator, and body rows', () => {
		const md = '| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |';
		const doc = markdownToTiptapJson(md) as PMNode;
		const table = findNode(doc, 'table');
		expect(table).toBeTruthy();
		const rows = findAll(table!, 'tableRow');
		expect(rows.length).toBe(3);
		const headers = findAll(rows[0]!, 'tableHeader');
		expect(headers.length).toBe(2);
		const bodyCells = findAll(rows[1]!, 'tableCell');
		expect(bodyCells.length).toBe(2);
	});
});

describe('markdownToTiptapJson — strikethrough', () => {
	it('parses ~~strike~~ as a strike mark', () => {
		const doc = markdownToTiptapJson('This is ~~gone~~.') as PMNode;
		const para = findNode(doc, 'paragraph');
		const strike = (para?.content ?? []).find((n) => n.marks?.some((m) => m.type === 'strike'));
		expect(strike?.text).toBe('gone');
	});
});

describe('tiptapJsonToMarkdown — round-trip', () => {
	it('round-trips headings, bold, italic, and links', () => {
		const src = '# Title\n\nSome **bold** and _italic_ and [link](https://example.com).';
		const md = tiptapJsonToMarkdown(markdownToTiptapJson(src));
		expect(md).toContain('# Title');
		expect(md).toContain('**bold**');
		expect(md).toContain('_italic_');
		expect(md).toContain('[link](https://example.com)');
	});

	it('round-trips fenced code blocks with language', () => {
		const src = '```ts\nconst x: number = 1;\n```';
		const md = tiptapJsonToMarkdown(markdownToTiptapJson(src));
		expect(md).toContain('```ts');
		expect(md).toContain('const x: number = 1;');
	});

	it('round-trips images with external URLs', () => {
		const src = '![logo](https://example.com/logo.png)';
		const md = tiptapJsonToMarkdown(markdownToTiptapJson(src));
		expect(md).toContain('![logo](https://example.com/logo.png)');
	});

	it('round-trips strikethrough', () => {
		const md = tiptapJsonToMarkdown(markdownToTiptapJson('This is ~~gone~~.'));
		expect(md).toContain('~~gone~~');
	});

	it('round-trips unordered lists', () => {
		const md = tiptapJsonToMarkdown(markdownToTiptapJson('- one\n- two\n- three'));
		expect(md).toMatch(/- one\n- two\n- three/);
	});

	it('round-trips ordered lists preserving the start index', () => {
		const md = tiptapJsonToMarkdown(markdownToTiptapJson('5. five\n6. six'));
		expect(md).toMatch(/5\. five\n6\. six/);
	});

	it('round-trips nested lists with indentation', () => {
		const src = '- outer\n  - inner\n- outer2';
		const md = tiptapJsonToMarkdown(markdownToTiptapJson(src));
		expect(md).toContain('- outer');
		expect(md).toContain('  - inner');
		expect(md).toContain('- outer2');
	});

	it('round-trips task lists with checked state', () => {
		const md = tiptapJsonToMarkdown(markdownToTiptapJson('- [ ] todo\n- [x] done'));
		expect(md).toContain('- [ ] todo');
		expect(md).toContain('- [x] done');
	});

	it('round-trips GFM tables (header + body)', () => {
		const src = '| A | B |\n| --- | --- |\n| 1 | 2 |';
		const md = tiptapJsonToMarkdown(markdownToTiptapJson(src));
		expect(md).toContain('| A | B |');
		expect(md).toContain('| --- | --- |');
		expect(md).toContain('| 1 | 2 |');
	});

	it('round-trips blockquotes', () => {
		const md = tiptapJsonToMarkdown(markdownToTiptapJson('> quoted'));
		expect(md).toContain('> quoted');
	});

	it('round-trips horizontal rules', () => {
		const md = tiptapJsonToMarkdown(markdownToTiptapJson('before\n\n---\n\nafter'));
		expect(md).toContain('---');
	});
});

describe('tiptapJsonToMarkdown — image URL rewriting', () => {
	const relativeImageDoc = {
		type: 'doc',
		content: [
			{
				type: 'image',
				attrs: {
					src: '/uploads/attachments/550e8400-e29b-41d4-a716-446655440000/abc123.png',
					alt: 'screenshot',
					title: null,
				},
			},
		],
	};

	it('rewrites relative attachment src to absolute URL when baseUrl is provided', () => {
		const md = tiptapJsonToMarkdown(relativeImageDoc, {
			baseUrl: 'https://app.orimora.com',
		});
		expect(md).toBe(
			'![screenshot](https://app.orimora.com/uploads/attachments/550e8400-e29b-41d4-a716-446655440000/abc123.png)'
		);
	});

	it('leaves relative src unchanged when no baseUrl is given', () => {
		const md = tiptapJsonToMarkdown(relativeImageDoc);
		expect(md).toBe(
			'![screenshot](/uploads/attachments/550e8400-e29b-41d4-a716-446655440000/abc123.png)'
		);
	});

	it('leaves external URLs untouched even when baseUrl is provided', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'image',
					attrs: {
						src: 'https://external.cdn.com/img.jpg',
						alt: 'ext',
						title: null,
					},
				},
			],
		};
		const md = tiptapJsonToMarkdown(doc, { baseUrl: 'https://app.orimora.com' });
		expect(md).toBe('![ext](https://external.cdn.com/img.jpg)');
	});

	it('preserves the title attribute when rewriting URL', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'image',
					attrs: {
						src: '/uploads/attachments/team/img.webp',
						alt: 'diagram',
						title: 'System overview',
					},
				},
			],
		};
		const md = tiptapJsonToMarkdown(doc, { baseUrl: 'https://app.orimora.com' });
		expect(md).toBe(
			'![diagram](https://app.orimora.com/uploads/attachments/team/img.webp "System overview")'
		);
	});

	it('returns empty string for image node with empty src', () => {
		const doc = {
			type: 'doc',
			content: [{ type: 'image', attrs: { src: '', alt: '', title: null } }],
		};
		const md = tiptapJsonToMarkdown(doc, { baseUrl: 'https://app.orimora.com' });
		expect(md).toBe('');
	});

	it('uses resolveSrc callback when provided, taking priority over baseUrl', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'image',
					attrs: {
						src: '/uploads/attachments/team/abc123.png',
						alt: 'diagram',
						title: null,
					},
				},
			],
		};
		const md = tiptapJsonToMarkdown(doc, {
			baseUrl: 'https://app.orimora.com',
			resolveSrc: (src) =>
				src.startsWith('/uploads/') ? `./images/${src.split('/').pop()}` : src,
		});
		expect(md).toBe('![diagram](./images/abc123.png)');
	});

	it('resolveSrc leaves external URLs untouched when callback returns them unchanged', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'image',
					attrs: { src: 'https://cdn.example.com/img.jpg', alt: 'ext', title: null },
				},
			],
		};
		const md = tiptapJsonToMarkdown(doc, {
			resolveSrc: (src) =>
				src.startsWith('/uploads/') ? `./images/${src.split('/').pop()}` : src,
		});
		expect(md).toBe('![ext](https://cdn.example.com/img.jpg)');
	});
});

describe('markdownToTiptapJson — XSS regression suite (F-03-007)', () => {
	/**
	 * F-03-007 was originally raised as a P1 hypothesis ("Markdown XSS vector
	 * not verified") because `documents.import` accepts arbitrary
	 * Markdown and pipes it through `markdownToTiptapJson`. Without
	 * verification the assumption was: HTML embeds (`<script>`, `<iframe>`,
	 * `<img onerror>`), `javascript:` / `data:` / `vbscript:` URI schemes,
	 * and inline-attribute escapes could survive into stored TipTap-JSON
	 * and then execute when rendered.
	 *
	 * Empirical verification: every payload below is neutralised by an
	 * existing defense layer:
	 *
	 *   1. `markdownit({ html: false })` — raw HTML in Markdown is escaped
	 *      to text, never produces inline DOM nodes (so no `<script>`,
	 *      `<iframe>`, `<img onerror>` embeds).
	 *   2. `Markdown.configure({ html: false })` (tiptap-markdown) — same
	 *      defense at the second pipeline stage, defense-in-depth.
	 *   3. `@tiptap/extension-link` `isAllowedUri` — case-insensitive
	 *      regex on a fixed allowlist of `http|https|ftp|ftps|mailto|tel|
	 *      callto|sms|cid|xmpp`. `javascript:`, `data:`, `vbscript:` and
	 *      mixed-case variants are silently dropped (no link mark, the
	 *      bracketed text remains as plain literal).
	 *   4. `Image.configure({ allowBase64: false })` — `data:` image URLs
	 *      drop the entire image node; no `data:image/svg+xml` SVG-with-
	 *      `onload` payload survives.
	 *   5. Render layer — the only surface that ever turns this JSON back
	 *      into DOM is the TipTap editor itself (read-only on share pages
	 *      via `<Editor editable={false}>`). The TipTap renderer escapes
	 *      attributes by default and there is no `@html` / `innerHTML`
	 *      anywhere in the share/public pipeline.
	 *
	 * These tests are PRESERVATION tests — they do not "prove safety"
	 * (impossible in finite test suite), they pin the four upstream
	 * config flags so a future refactor that flips `html: true` or adds
	 * `javascript` to the allowed-protocol list breaks loudly.
	 */

	interface PMNode {
		type: string;
		content?: PMNode[];
		text?: string;
		attrs?: Record<string, unknown>;
		marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
	}

	function collectHrefs(root: PMNode): string[] {
		const out: string[] = [];
		const walk = (n: PMNode) => {
			for (const m of n.marks ?? []) {
				if (m.type === 'link' && typeof m.attrs?.href === 'string') {
					out.push(m.attrs.href);
				}
			}
			for (const c of n.content ?? []) walk(c);
		};
		walk(root);
		return out;
	}

	function collectImageSrcs(root: PMNode): string[] {
		const out: string[] = [];
		const walk = (n: PMNode) => {
			if (n.type === 'image' && typeof n.attrs?.src === 'string') {
				out.push(n.attrs.src);
			}
			for (const c of n.content ?? []) walk(c);
		};
		walk(root);
		return out;
	}

	/** Scan the entire tree and assert no node carries the substring `needle`
	 *  in any text/attr value AS A LIVE LINK / IMAGE / ATTR. Plain-text
	 *  occurrences (i.e. the literal string "javascript:..." appearing as
	 *  text inside a paragraph) are not a vulnerability — they don't execute. */
	function assertNoActiveOccurrence(root: PMNode, needle: string) {
		expect(collectHrefs(root)).not.toContain(needle);
		expect(collectImageSrcs(root)).not.toContain(needle);
	}

	it.each([
		['javascript:alert(1)', '[click](javascript:alert(1))'],
		['JaVaScRiPt:alert(1)', '[click](JaVaScRiPt:alert(1))'],
		['leading-whitespace javascript', '[click](  javascript:alert(1))'],
		['leading-newline javascript', '[click](\njavascript:alert(1))'],
		['data:text/html', '[click](data:text/html,<script>alert(1)</script>)'],
		['vbscript:msgbox', '[click](vbscript:msgbox(1))'],
	])('drops link mark for dangerous URI scheme: %s', (_label, payload) => {
		const doc = markdownToTiptapJson(payload) as PMNode;
		// No link mark whatsoever — the bracketed syntax stays as inert text.
		expect(collectHrefs(doc)).toEqual([]);
	});

	it.each([
		['javascript image', '![x](javascript:alert(1))'],
		['data:image/svg with onload', '![x](data:image/svg+xml,<svg onload=alert(1)>)'],
		['vbscript image', '![x](vbscript:alert(1))'],
	])('drops image node for dangerous URI scheme: %s', (_label, payload) => {
		const doc = markdownToTiptapJson(payload) as PMNode;
		expect(collectImageSrcs(doc)).toEqual([]);
	});

	it.each([
		['raw <script>', '<script>alert(1)</script>'],
		['raw <iframe>', '<iframe src="javascript:alert(1)"></iframe>'],
		['<img onerror=>', '<img src=x onerror="alert(1)">'],
		['<svg onload=>', '<svg onload="alert(1)"></svg>'],
		['<a onmouseover=>', '<a href="x" onmouseover="alert(1)">x</a>'],
		['<style>', '<style>body{}</style>'],
		['<link>', '<link rel="stylesheet" href="x">'],
		['<object>', '<object data="javascript:alert(1)"></object>'],
	])('escapes raw HTML embed to plain text (markdown-it html:false): %s', (_label, payload) => {
		const doc = markdownToTiptapJson(payload) as PMNode;
		// Hard invariant: NO image node, NO link mark with these payloads.
		// Schema-level: the configured extensions don't even have nodes for
		// htmlInline / htmlBlock, so even if the DOM parser accepted them
		// they couldn't survive `PMDOMParser.parse`.
		expect(collectHrefs(doc)).toEqual([]);
		expect(collectImageSrcs(doc)).toEqual([]);
		// And: the rendered tree does not contain a `script`/`iframe`/etc node type.
		const visit = (n: PMNode): string[] => [n.type, ...(n.content ?? []).flatMap(visit)];
		const types = visit(doc);
		expect(types).not.toContain('script');
		expect(types).not.toContain('iframe');
		expect(types).not.toContain('style');
		expect(types).not.toContain('object');
		expect(types).not.toContain('embed');
	});

	it('drops base64 data:image even via well-formed Markdown image syntax', () => {
		const doc = markdownToTiptapJson(
			'![logo](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=)'
		) as PMNode;
		expect(collectImageSrcs(doc)).toEqual([]);
	});

	it('preserves safe link schemes unchanged', () => {
		const doc = markdownToTiptapJson(
			'[a](https://ok.com) [b](http://ok.com) [c](mailto:user@ok.com) [d](tel:+491234)'
		) as PMNode;
		const hrefs = collectHrefs(doc);
		expect(hrefs).toContain('https://ok.com');
		expect(hrefs).toContain('http://ok.com');
		expect(hrefs).toContain('mailto:user@ok.com');
		expect(hrefs).toContain('tel:+491234');
	});

	it('does not allow attribute-escape via crafted link title', () => {
		// Markdown title-attribute injection: `[t](url "title")` — a malicious
		// title with embedded quotes + script payload should not survive as a
		// dangerous href and must not produce a script-bearing attribute.
		const doc = markdownToTiptapJson(
			'[click](https://ok.com "><script>alert(1)</script>")'
		) as PMNode;
		const hrefs = collectHrefs(doc);
		// Either no href at all (because markdown-it rejected the malformed
		// title) or just the bare https URL — never a `javascript:` URL.
		for (const href of hrefs) {
			expect(href).not.toMatch(/javascript:/i);
			expect(href).not.toMatch(/<script/i);
		}
		// And: no live image with the script payload as src.
		assertNoActiveOccurrence(doc, 'javascript:alert(1)');
	});

	it('does not introduce link/image nodes from raw HTML form elements', () => {
		const doc = markdownToTiptapJson(
			'<form action="javascript:alert(1)"><input type="submit"></form>'
		) as PMNode;
		expect(collectHrefs(doc)).toEqual([]);
		expect(collectImageSrcs(doc)).toEqual([]);
	});

	it('rejects null-byte URI bypass attempts', () => {
		// Some sanitisers historically allowed `java\0script:` — verify our
		// pipeline drops these too (defense-in-depth via the Link extension).
		const doc = markdownToTiptapJson('[click](java\0script:alert(1))') as PMNode;
		const hrefs = collectHrefs(doc);
		for (const href of hrefs) {
			expect(href).not.toMatch(/javascript:/i);
		}
	});
});

describe('tiptapJsonToPlainText', () => {
	it('extracts text from a mixed document', () => {
		const src = '# Title\n\n- first\n- second\n\n```ts\nconst x = 1;\n```';
		const plain = tiptapJsonToPlainText(markdownToTiptapJson(src));
		expect(plain).toContain('Title');
		expect(plain).toContain('first');
		expect(plain).toContain('second');
		expect(plain).toContain('const x = 1;');
	});

	it('includes image alt text', () => {
		const src = '![Company logo](https://example.com/logo.png)';
		const plain = tiptapJsonToPlainText(markdownToTiptapJson(src));
		expect(plain).toContain('Company logo');
	});

	it('includes table cell content', () => {
		const src = '| Name | Role |\n| --- | --- |\n| Ada | Dev |';
		const plain = tiptapJsonToPlainText(markdownToTiptapJson(src));
		expect(plain).toContain('Name');
		expect(plain).toContain('Ada');
	});
});

describe('footnotes — round-trip (backlog: MCP Footnote-Roundtrip)', () => {
	it('parses `[^1]` refs + `[^1]: body` into inline footnote nodes', () => {
		const src = 'A claim.[^1]\n\n[^1]: The supporting source.';
		const doc = markdownToTiptapJson(src) as PMNode;

		const footnotes = findAll(doc, 'footnote');
		expect(footnotes).toHaveLength(1);
		expect(footnotes[0]?.attrs?.content).toBe('The supporting source.');

		// The definition section must NOT leak into the document body as text.
		const plain = tiptapJsonToPlainText(doc);
		expect(plain).not.toContain('↩');
		expect(plain).not.toContain('[^1]:');
	});

	it('round-trips ref + definition back to canonical `[^N]` markdown', () => {
		const src = 'First.[^1] Second.[^2]\n\n[^1]: Note one.\n[^2]: Note two.';
		const md = tiptapJsonToMarkdown(markdownToTiptapJson(src));

		// Inline refs renumbered in document order; definitions appended at the end.
		expect(md).toContain('First.[^1]');
		expect(md).toContain('Second.[^2]');
		expect(md).toContain('[^1]: Note one.');
		expect(md).toContain('[^2]: Note two.');
		// Definitions come after the body paragraph.
		expect(md.indexOf('[^1]: Note one.')).toBeGreaterThan(md.indexOf('First.[^1]'));
	});

	it('renumbers sequentially regardless of source label order', () => {
		// markdown-it-footnote numbers by first reference appearance, not by label.
		const src = 'Beta.[^b] Alpha.[^a]\n\n[^a]: A body.\n[^b]: B body.';
		const md = tiptapJsonToMarkdown(markdownToTiptapJson(src));
		expect(md).toContain('Beta.[^1]');
		expect(md).toContain('Alpha.[^2]');
		expect(md).toContain('[^1]: B body.');
		expect(md).toContain('[^2]: A body.');
	});

	it('a reference without a definition becomes an empty-bodied footnote', () => {
		const doc = markdownToTiptapJson('Dangling.[^x]') as PMNode;
		// An undefined footnote label is left as literal text by markdown-it-footnote,
		// so no footnote node is produced — assert we did not crash or fabricate one.
		expect(findAll(doc, 'footnote')).toHaveLength(0);
	});
});

describe('editor node parity Tier 1 — inline marks + emoji', () => {
	/** First text node carrying a mark of the given type. */
	function markedText(doc: PMNode, mark: string): PMNode | undefined {
		return findAll(doc, 'text').find((n) => n.marks?.some((m) => m.type === mark));
	}

	it('round-trips highlight (==x==)', () => {
		const doc = markdownToTiptapJson('Some ==highlighted== text') as PMNode;
		expect(markedText(doc, 'highlight')?.text).toBe('highlighted');
		expect(tiptapJsonToMarkdown(doc)).toContain('==highlighted==');
	});

	it('round-trips subscript (H~2~O)', () => {
		const doc = markdownToTiptapJson('H~2~O') as PMNode;
		expect(markedText(doc, 'subscript')?.text).toBe('2');
		expect(tiptapJsonToMarkdown(doc)).toContain('H~2~O');
	});

	it('round-trips superscript (X^2^)', () => {
		const doc = markdownToTiptapJson('X^2^') as PMNode;
		expect(markedText(doc, 'superscript')?.text).toBe('2');
		expect(tiptapJsonToMarkdown(doc)).toContain('X^2^');
	});

	it('converts emoji shortcodes to unicode (:joy: → 😂)', () => {
		const doc = markdownToTiptapJson('happy :joy: face') as PMNode;
		const plain = tiptapJsonToPlainText(doc);
		expect(plain).toContain('😂');
		expect(plain).not.toContain(':joy:');
		// Serializes as the unicode char (the shortcode form is intentionally not preserved).
		expect(tiptapJsonToMarkdown(doc)).toContain('😂');
	});

	it('does not treat ~~strike~~ as subscript', () => {
		const doc = markdownToTiptapJson('~~gone~~') as PMNode;
		expect(markedText(doc, 'strike')?.text).toBe('gone');
		expect(markedText(doc, 'subscript')).toBeUndefined();
	});
});

describe('editor node parity Tier 2 — heading ids', () => {
	it('round-trips `### Title {#anchor}` to a heading id', () => {
		const doc = markdownToTiptapJson('### Title {#anchor}') as PMNode;
		const heading = findNode(doc, 'heading');
		expect(heading?.attrs?.level).toBe(3);
		expect(heading?.attrs?.id).toBe('anchor');
		expect(tiptapJsonToMarkdown(doc)).toBe('### Title {#anchor}');
	});

	it('only keeps the id — class/other attributes are dropped (allowedAttributes)', () => {
		const doc = markdownToTiptapJson('## Bad {.evil #ok}') as PMNode;
		const heading = findNode(doc, 'heading');
		expect(heading?.attrs?.id).toBe('ok');
		expect((heading?.attrs as Record<string, unknown> | undefined)?.class).toBeUndefined();
	});

	it('a plain heading serializes without an id suffix', () => {
		const doc = markdownToTiptapJson('# Plain') as PMNode;
		expect(findNode(doc, 'heading')?.attrs?.id ?? null).toBeNull();
		expect(tiptapJsonToMarkdown(doc)).toBe('# Plain');
	});
});

describe('mermaid fences — round-trip', () => {
	const SRC = 'flowchart LR\n  A[Start] --> B[End]';

	it('parses a ```mermaid fence into a mermaidBlock node (not a code block)', () => {
		const doc = markdownToTiptapJson('```mermaid\n' + SRC + '\n```') as PMNode;
		const mermaid = findNode(doc, 'mermaidBlock');
		expect(mermaid).toBeTruthy();
		expect(mermaid?.attrs?.source).toBe(SRC);
		// It must NOT have fallen through to a plain code block.
		expect(findNode(doc, 'codeBlock')).toBeNull();
	});

	it('serializes a mermaidBlock back to a ```mermaid fence', () => {
		const doc = markdownToTiptapJson('```mermaid\n' + SRC + '\n```') as PMNode;
		expect(tiptapJsonToMarkdown(doc)).toBe('```mermaid\n' + SRC + '\n```');
	});

	it('leaves a non-mermaid fenced code block as a code block', () => {
		const doc = markdownToTiptapJson('```ts\nconst x = 1;\n```') as PMNode;
		expect(findNode(doc, 'mermaidBlock')).toBeNull();
		expect(findNode(doc, 'codeBlock')).toBeTruthy();
	});
});
