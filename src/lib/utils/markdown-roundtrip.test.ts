/**
 * Round-trip fidelity matrix (MD-1 … MD-9) — the permanent gate.
 *
 * Every case below goes document → Markdown → document and must come back
 * structurally identical. This is what keeps the Obsidian sync, the MCP tools
 * and the v1 API from silently destroying content: when someone extends the
 * editor without teaching the serialiser about it, a case here goes red.
 *
 * Deliberate exceptions live in ACCEPTED_ATTRIBUTE_NOISE (defaults the parser
 * fills in) and in the "known lossy" block at the end, which documents what
 * GFM Markdown genuinely cannot carry.
 */
import { describe, it, expect } from 'vitest';
import { tiptapJsonToMarkdown, markdownToTiptapJson } from './markdown';
import { CALLOUT_TYPE_NAMES } from '#lib/components/editor/callout.ts';

const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, marks?: unknown[]) => ({
	type: 'text',
	text,
	...(marks ? { marks } : {}),
});
const li = (...content: unknown[]) => ({ type: 'listItem', content });
const doc = (...content: unknown[]) => ({ type: 'doc', content });

/**
 * Attributes the parser fills with defaults — not content loss.
 *
 * Deliberately short: `align`, `id`, `language`, `start` and `title` were on
 * this list and thereby hid exactly the attributes whose survival is the point
 * of this suite (critic LOW-3). They are compared for real now.
 */
const ACCEPTED_ATTRIBUTE_NOISE = new Set([
	'tight',
	'colspan',
	'rowspan',
	'colwidth',
	'width',
	'height',
	'class',
	'target',
	'rel',
	'mentionSuggestionChar',
]);

/**
 * `footnote.id` defaults to a fresh UUID on every schema build, so it can never
 * compare equal. Scoped to that one node instead of ignoring `id` everywhere —
 * heading anchors must still be compared.
 */
function isNoiseAttribute(nodeType: unknown, key: string): boolean {
	if (ACCEPTED_ATTRIBUTE_NOISE.has(key)) return true;
	return nodeType === 'footnote' && key === 'id';
}

/** Strips default-ish attributes and empty attr bags so the diff shows real damage. */
function normalise(node: unknown): unknown {
	if (Array.isArray(node)) return node.map(normalise);
	if (!node || typeof node !== 'object') return node;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
		if (key === 'attrs' && value && typeof value === 'object') {
			const attrs: Record<string, unknown> = {};
			const nodeType = (node as Record<string, unknown>).type;
			for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
				if (isNoiseAttribute(nodeType, k)) continue;
				if (v === null || v === undefined) continue;
				attrs[k] = v;
			}
			if (Object.keys(attrs).length > 0) out.attrs = attrs;
			continue;
		}
		if (key === 'marks' && Array.isArray(value) && value.length === 0) continue;
		out[key] = normalise(value);
	}
	return out;
}

function roundTrip(input: unknown): unknown {
	return markdownToTiptapJson(tiptapJsonToMarkdown(input as object));
}

function expectLossless(input: unknown): void {
	expect(normalise(roundTrip(input))).toEqual(normalise(input));
}

describe('round-trip: content that used to be destroyed (MD-1 … MD-9)', () => {
	it('MD-1 callout keeps its type and body', () => {
		for (const type of ['info', 'warning', 'danger', 'success', 'note']) {
			expectLossless(
				doc({ type: 'callout', attrs: { type }, content: [p(t('Hinweistext'))] })
			);
		}
	});

	it('MD-1 callout with a list inside', () => {
		expectLossless(
			doc({
				type: 'callout',
				attrs: { type: 'warning' },
				content: [p(t('Achtung')), { type: 'bulletList', content: [li(p(t('Punkt')))] }],
			})
		);
	});

	it('MD-1 callout serialises to the Obsidian/GitHub syntax', () => {
		const md = tiptapJsonToMarkdown(
			doc({ type: 'callout', attrs: { type: 'info' }, content: [p(t('Text'))] }) as object
		);
		expect(md).toBe('> [!info]\n> Text');
	});

	it('MD-2 block math', () => {
		expectLossless(doc({ type: 'blockMath', attrs: { latex: 'E = mc^2' } }));
		expect(
			tiptapJsonToMarkdown(doc({ type: 'blockMath', attrs: { latex: 'x^2' } }) as object)
		).toBe('$$\nx^2\n$$');
	});

	it('MD-3 inline math inside a sentence', () => {
		expectLossless(
			doc(p(t('Formel '), { type: 'inlineMath', attrs: { latex: 'x^2' } }, t(' Ende')))
		);
	});

	it('MD-4 underline', () => {
		expectLossless(doc(p(t('unterstrichen', [{ type: 'underline' }]))));
	});

	it('MD-5 mention keeps id and label', () => {
		expectLossless(
			doc(p(t('Hi '), { type: 'mention', attrs: { id: 'u-1', label: 'Sebastian' } }))
		);
	});

	it('MD-6 block embed keeps its source', () => {
		expectLossless(
			// A real embed src — the same value `resolveEmbedUrl` produces in the UI.
			doc({
				type: 'blockEmbed',
				attrs: {
					src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
					title: 'Video',
				},
			})
		);
	});

	it('MD-7 a line break inside a heading no longer splits it', () => {
		const heading = doc({
			type: 'heading',
			attrs: { level: 2 },
			content: [t('Teil A'), { type: 'hardBreak' }, t('Teil B')],
		});
		const back = roundTrip(heading) as { content: Array<{ type: string }> };
		expect(back.content).toHaveLength(1);
		expect(back.content[0]?.type).toBe('heading');
	});

	it('MD-8 a standalone image does not gain a wrapper paragraph', () => {
		const back = roundTrip(doc({ type: 'image', attrs: { src: '/a.png', alt: 'x' } })) as {
			content: Array<{ type: string }>;
		};
		expect(back.content.map((n) => n.type)).toEqual(['image']);
	});

	it('MD-9 table alignment survives', () => {
		const table = doc({
			type: 'table',
			content: [
				{
					type: 'tableRow',
					content: [
						{
							type: 'tableHeader',
							attrs: { align: 'center' },
							content: [p(t('Mitte'))],
						},
						{
							type: 'tableHeader',
							attrs: { align: 'right' },
							content: [p(t('Rechts'))],
						},
					],
				},
				{
					type: 'tableRow',
					content: [
						{ type: 'tableCell', attrs: {}, content: [p(t('a'))] },
						{ type: 'tableCell', attrs: {}, content: [p(t('b'))] },
					],
				},
			],
		});
		const md = tiptapJsonToMarkdown(table as object);
		expect(md).toContain('| :---: | ---: |');
		const back = roundTrip(table) as any;
		const header = back.content[0].content[0].content;
		expect(header.map((c: any) => c.attrs.align)).toEqual(['center', 'right']);
	});
});

describe('round-trip: prose must stay prose (no false structure)', () => {
	const proseCases = [
		'Der Preis ist 5$ und 10$ dazu',
		'Preis 5$-10$ heute',
		'Kosten: 100$ pro Monat',
		'Datei_mit_unterstrichen.txt',
		'5 * 3 = 15',
		'Spalte | andere Spalte',
		'Ein Satz mit <u> als Zeichen? Nein.',
	];
	for (const prose of proseCases) {
		it(`keeps "${prose.slice(0, 32)}" as plain text`, () => {
			expectLossless(doc(p(t(prose))));
		});
	}
});

describe('round-trip: the previously clean cases stay clean (regression)', () => {
	const cases: Array<[string, unknown]> = [
		[
			'heading with anchor',
			{ type: 'heading', attrs: { level: 3, id: 'anker' }, content: [t('Titel')] },
		],
		['paragraph', p(t('Ganz normaler Text.'))],
		['blockquote', { type: 'blockquote', content: [p(t('Zitat'))] }],
		[
			'nested blockquote',
			{ type: 'blockquote', content: [{ type: 'blockquote', content: [p(t('tief'))] }] },
		],
		[
			'nested bullet list',
			{
				type: 'bulletList',
				content: [li(p(t('A')), { type: 'bulletList', content: [li(p(t('A1')))] })],
			},
		],
		[
			'task list',
			{
				type: 'taskList',
				content: [
					{ type: 'taskItem', attrs: { checked: true }, content: [p(t('erledigt'))] },
					{ type: 'taskItem', attrs: { checked: false }, content: [p(t('offen'))] },
				],
			},
		],
		[
			'code block',
			{ type: 'codeBlock', attrs: { language: 'typescript' }, content: [t('const a = 1;')] },
		],
		['horizontal rule', { type: 'horizontalRule' }],
		['mermaid', { type: 'mermaidBlock', attrs: { source: 'flowchart LR\n  A-->B' } }],
		['footnote', p(t('Text'), { type: 'footnote', attrs: { content: 'Die Fußnote' } })],
		['hard break in paragraph', p(t('Zeile1'), { type: 'hardBreak' }, t('Zeile2'))],
		['bold', p(t('fett', [{ type: 'bold' }]))],
		['italic', p(t('kursiv', [{ type: 'italic' }]))],
		['strike', p(t('weg', [{ type: 'strike' }]))],
		['inline code', p(t('code', [{ type: 'code' }]))],
		['highlight', p(t('gelb', [{ type: 'highlight' }]))],
		['subscript', p(t('tief', [{ type: 'subscript' }]))],
		['superscript', p(t('hoch', [{ type: 'superscript' }]))],
		['combined marks', p(t('fett+kursiv', [{ type: 'bold' }, { type: 'italic' }]))],
		['link', p(t('Link', [{ type: 'link', attrs: { href: 'https://example.com' } }]))],
	];
	for (const [name, node] of cases) {
		it(name, () => expectLossless(doc(node)));
	}
});

describe('round-trip: documented limits (GFM cannot carry these)', () => {
	it('comment anchors are dropped — the fidelity guard covers this', () => {
		const back = roundTrip(
			doc(p(t('markiert', [{ type: 'commentMark', attrs: { commentId: 'c-1' } }])))
		);
		expect(JSON.stringify(back)).not.toContain('commentMark');
	});

	it('merged table cells lose the merge', () => {
		const back = roundTrip(
			doc({
				type: 'table',
				content: [
					{
						type: 'tableRow',
						content: [
							{ type: 'tableHeader', attrs: { colspan: 2 }, content: [p(t('Span'))] },
						],
					},
					{
						type: 'tableRow',
						content: [
							{ type: 'tableCell', attrs: {}, content: [p(t('A'))] },
							{ type: 'tableCell', attrs: {}, content: [p(t('B'))] },
						],
					},
				],
			})
		) as any;
		expect(back.content[0].content[0].content[0].attrs.colspan).toBe(1);
	});
});

// Critic-pass regressions. Every case here lost content before the fix.
describe('round-trip: critic regressions', () => {
	it('HOCH-1: formatting inside the first callout line survives', () => {
		expectLossless(
			doc({
				type: 'callout',
				attrs: { type: 'info' },
				content: [
					p(
						t('Wichtig: '),
						t('fett', [{ type: 'bold' }]),
						t(' und '),
						t('Link', [{ type: 'link', attrs: { href: 'https://example.com' } }])
					),
				],
			})
		);
	});

	it('HOCH-1: inline nodes in the first callout line survive', () => {
		expectLossless(
			doc({
				type: 'callout',
				attrs: { type: 'note' },
				content: [p(t('Formel '), { type: 'inlineMath', attrs: { latex: 'x^2' } })],
			})
		);
	});

	it('HOCH-2: an Obsidian callout title is kept as its own paragraph, not glued to the body', () => {
		const back = markdownToTiptapJson('> [!info] Der Titel\n> Der Body') as any;
		const callout = back.content[0];
		expect(callout.type).toBe('callout');
		expect(callout.attrs.type).toBe('info');
		const texts = JSON.stringify(callout.content);
		expect(texts).toContain('Der Titel');
		expect(texts).toContain('Der Body');
		// The two must NOT have been merged into one run.
		expect(texts).not.toContain('Der Titel Der Body');
	});

	it('HOCH-1: an image in the first callout line is not deleted', () => {
		const back = markdownToTiptapJson('> [!warning]\n> ![Bild](/a.png)') as any;
		expect(JSON.stringify(back)).toContain('/a.png');
	});

	it('MITTEL-4: an empty <u></u> does not eat surrounding characters', () => {
		expectLossless(doc(p(t('Text mit <u></u> leer'))));
	});

	it('MITTEL-5: every callout type the editor offers is recognised again', () => {
		for (const type of CALLOUT_TYPE_NAMES) {
			const back = markdownToTiptapJson(`> [!${type}]\n> Inhalt`) as any;
			expect(back.content[0]?.type, type).toBe('callout');
			expect(back.content[0]?.attrs?.type, type).toBe(type);
		}
	});

	it('stays stable across repeated round-trips (no growth, no decay)', () => {
		const start = doc(
			{
				type: 'callout',
				attrs: { type: 'info' },
				content: [p(t('A'), t('b', [{ type: 'bold' }]))],
			},
			{ type: 'blockMath', attrs: { latex: 'E = mc^2' } },
			{ type: 'codeBlock', attrs: { language: 'ts' }, content: [t('const a = 1;')] },
			p(t('Formel '), { type: 'inlineMath', attrs: { latex: 'a^2' } })
		);
		const once = roundTrip(start);
		const twice = roundTrip(once);
		const thrice = roundTrip(twice);
		expect(normalise(twice)).toEqual(normalise(once));
		expect(normalise(thrice)).toEqual(normalise(once));
	});
});

// Second critic pass: security + silent corruption.
describe('round-trip: security', () => {
	it('HIGH-1: an embed marker on a non-allowlisted URL never becomes an iframe source', () => {
		const hostile = [
			'https://evil.example/pwn',
			'//evil.example',
			'/uploads/attachments/foo.png',
			'data:image/png;base64,AAAA',
			'http://youtu.be/dQw4w9WgXcQ',
		];
		for (const href of hostile) {
			const back = markdownToTiptapJson(`[T](${href} "orimora:embed")`) as any;
			expect(JSON.stringify(back), href).not.toContain('blockEmbed');
		}
	});

	it('HIGH-1: allowlisted providers still round-trip', () => {
		for (const src of [
			'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
			'https://player.vimeo.com/video/123456789',
		]) {
			expectLossless(doc({ type: 'blockEmbed', attrs: { src, title: 'Video' } }));
		}
	});

	it('MEDIUM-1: a hostile mention label cannot inject a link into the exported Markdown', () => {
		const source = doc(
			p({ type: 'mention', attrs: { id: 'u1', label: 'x](https://evil.example) [y' } })
		);
		const back = markdownToTiptapJson(tiptapJsonToMarkdown(source)) as any;
		// No link mark, no second node: the label stays a label.
		expect(JSON.stringify(back)).not.toContain('"link"');
		expectLossless(source);
	});

	it('MEDIUM-1: a hostile embed title cannot inject a link either', () => {
		const node = {
			type: 'blockEmbed',
			attrs: {
				src: 'https://player.vimeo.com/video/123456789',
				title: 'x](https://evil.example) [',
			},
		};
		const back = markdownToTiptapJson(tiptapJsonToMarkdown(doc(node as any))) as any;
		expect(JSON.stringify(back)).not.toContain('"link"');
		expectLossless(doc(node as any));
	});

	it('MEDIUM-1: a hostile image alt cannot inject a link (alt brackets are a known limit)', () => {
		const md = tiptapJsonToMarkdown(
			doc({ type: 'image', attrs: { src: '/u/a.png', alt: 'a](https://evil.example) [c' } })
		);
		const back = markdownToTiptapJson(md) as any;
		// markdown-it drops escapes inside an alt, so the brackets are lost — but
		// no link to the attacker URL is ever created. The guard reports the loss
		// because `alt` is a content attribute.
		expect(JSON.stringify(back)).not.toContain('evil.example"');
		expect(JSON.stringify(back)).not.toContain('"link"');
	});

	it('a link title now survives instead of being silently dropped', () => {
		expectLossless(
			doc(p(t('x', [{ type: 'link', attrs: { href: 'https://a.example', title: 'T' } }])))
		);
	});
});

describe('round-trip: LaTeX is source-exact (critic HIGH-2)', () => {
	const FORMULAS = [
		String.raw`\begin{matrix} a \\ b \end{matrix}`,
		String.raw`\{ x \}`,
		String.raw`\#1`,
		String.raw`a \_ b`,
		String.raw`\frac{1}{2} + \sum_{i=0}^{n} x_i`,
		String.raw`\alpha \beta \gamma`,
	];

	it('block math survives every backslash escape', () => {
		for (const latex of FORMULAS) {
			expectLossless(doc({ type: 'blockMath', attrs: { latex } }));
		}
	});

	it('inline math survives backslash escapes', () => {
		for (const latex of [String.raw`\{x\}`, String.raw`x_i^{2}`, String.raw`\alpha`]) {
			expectLossless(doc(p(t('Vor '), { type: 'inlineMath', attrs: { latex } }, t(' nach'))));
		}
	});

	it('MITTEL-2: display math with a blank line stays one block', () => {
		expectLossless(doc({ type: 'blockMath', attrs: { latex: 'a = 1\n\nb = 2' } }));
	});

	it('an unterminated $$ stays prose', () => {
		const back = markdownToTiptapJson('$$ nicht geschlossen') as any;
		expect(JSON.stringify(back)).not.toContain('blockMath');
	});

	it('a dollar inside a code span is never math', () => {
		expectLossless(doc(p(t('Sieh '), t('$x^2$', [{ type: 'code' }]), t(' an'))));
	});
});

describe('round-trip: fenced blocks contain their own backticks', () => {
	it('a code block containing a fence stays one block', () => {
		expectLossless(
			doc({
				type: 'codeBlock',
				attrs: { language: 'md' },
				content: [t('Beispiel:\n```ts\nconst a = 1;\n```\nEnde')],
			})
		);
	});

	it('a mermaid block containing a fence stays one block', () => {
		expectLossless(
			doc({ type: 'mermaidBlock', attrs: { source: 'graph TD\n  A --> B\n  %% ```' } })
		);
	});
});

describe('round-trip: link cards', () => {
	it('a card survives as a card, not as a bare link', () => {
		const source = doc({
			type: 'linkCard',
			attrs: { url: 'https://example.com/artikel', title: 'Ein Artikel' },
		});
		const back = roundTrip(source) as any;
		expect(back.content[0].type).toBe('linkCard');
		expect(back.content[0].attrs.url).toBe('https://example.com/artikel');
		expect(back.content[0].attrs.title).toBe('Ein Artikel');
	});

	it('drops the refetchable cache but keeps url and title', () => {
		const back = roundTrip(
			doc({
				type: 'linkCard',
				attrs: {
					url: 'https://example.com/x',
					title: 'T',
					description: 'Eine Beschreibung',
					siteName: 'example.com',
				},
			})
		) as any;
		expect(back.content[0].attrs.url).toBe('https://example.com/x');
		expect(back.content[0].attrs.title).toBe('T');
		expect(back.content[0].attrs.description ?? null).toBeNull();
	});

	it('a hostile card title cannot inject a link', () => {
		const back = roundTrip(
			doc({
				type: 'linkCard',
				attrs: { url: 'https://example.com/x', title: 'a](https://evil.example) [b' },
			})
		) as any;
		// The title keeps its literal characters, but nothing links to evil.example
		// and no second node appeared next to the card.
		expect(back.content).toHaveLength(1);
		expect(back.content[0].type).toBe('linkCard');
		expect(back.content[0].attrs.url).toBe('https://example.com/x');
		expect(JSON.stringify(back)).not.toContain('"link"');
	});

	it('never builds a card from a non-http target', () => {
		for (const href of ['data:text/html,x', '/uploads/a.png', 'orimora:mention/u1']) {
			const back = markdownToTiptapJson(`[T](${href} "orimora:card")`) as any;
			expect(JSON.stringify(back), href).not.toContain('linkCard');
		}
	});

	it('a card with no title falls back to the url and still round-trips', () => {
		const back = roundTrip(
			doc({ type: 'linkCard', attrs: { url: 'https://example.com/x' } })
		) as any;
		expect(back.content[0].type).toBe('linkCard');
		expect(back.content[0].attrs.url).toBe('https://example.com/x');
	});
});
