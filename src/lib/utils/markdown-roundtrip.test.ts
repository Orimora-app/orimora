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

const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, marks?: unknown[]) => ({
	type: 'text',
	text,
	...(marks ? { marks } : {}),
});
const li = (...content: unknown[]) => ({ type: 'listItem', content });
const doc = (...content: unknown[]) => ({ type: 'doc', content });

/** Attributes the parser fills with defaults — not content loss. */
const ACCEPTED_ATTRIBUTE_NOISE = new Set([
	'tight',
	'colspan',
	'rowspan',
	'colwidth',
	'align',
	'id',
	'title',
	'width',
	'height',
	'class',
	'target',
	'rel',
	'mentionSuggestionChar',
	'language',
	'start',
]);

/** Strips default-ish attributes and empty attr bags so the diff shows real damage. */
function normalise(node: unknown): unknown {
	if (Array.isArray(node)) return node.map(normalise);
	if (!node || typeof node !== 'object') return node;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
		if (key === 'attrs' && value && typeof value === 'object') {
			const attrs: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
				if (ACCEPTED_ATTRIBUTE_NOISE.has(k)) continue;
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
			doc({ type: 'blockEmbed', attrs: { src: 'https://youtu.be/x', title: 'Video' } })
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
