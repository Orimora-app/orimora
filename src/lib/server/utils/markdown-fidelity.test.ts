import { describe, it, expect } from 'vitest';
import { tiptapJsonToMarkdown, markdownToTiptapJson } from '#lib/utils/markdown.ts';
import { getEditorSchema } from '#lib/editor-schema.ts';
import {
	MARKDOWN_LOSSY_MARKS,
	MARKDOWN_LOSSY_NODES,
	analyzeMarkdownFidelity,
	findLossyNodes,
	isMarkdownLossless,
} from '#lib/server/utils/markdown-fidelity.ts';

const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (value: string, marks?: unknown[]) => ({
	type: 'text',
	text: value,
	...(marks ? { marks } : {}),
});
const wrap = (node: unknown) => ({ type: 'doc', content: [node] });

/** One representative document per schema type, used for the round-trip proof. */
const SAMPLES: Record<string, unknown> = {
	// lossy
	blockEmbed: { type: 'blockEmbed', attrs: { src: 'https://example.com/v' } },
	blockMath: { type: 'blockMath', attrs: { latex: 'E=mc^2' } },
	callout: { type: 'callout', attrs: { variant: 'info' }, content: [para(text('box'))] },
	inlineMath: para(text('x '), { type: 'inlineMath', attrs: { latex: 'a^2' } }),
	mention: para(text('hi '), { type: 'mention', attrs: { id: 'u1', label: 'Seb' } }),
	commentMark: para(text('flagged', [{ type: 'commentMark', attrs: { commentId: 'c1' } }])),
	underline: para(text('under', [{ type: 'underline' }])),
	// control set — must survive
	// `description`/`siteName` are a refetchable cache, not content, so the card
	// only carries `url` and `title` through Markdown — and those must survive.
	linkCard: { type: 'linkCard', attrs: { url: 'https://example.com/a', title: 'A' } },
	heading: { type: 'heading', attrs: { level: 2, id: 'a-1' }, content: [text('H')] },
	blockquote: { type: 'blockquote', content: [para(text('quote'))] },
	bulletList: { type: 'bulletList', content: [{ type: 'listItem', content: [para(text('x'))] }] },
	taskList: {
		type: 'taskList',
		content: [{ type: 'taskItem', attrs: { checked: true }, content: [para(text('x'))] }],
	},
	codeBlock: { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('const a=1')] },
	table: {
		type: 'table',
		content: [
			{
				type: 'tableRow',
				content: [
					{ type: 'tableHeader', attrs: {}, content: [para(text('H'))] },
					{ type: 'tableCell', attrs: {}, content: [para(text('C'))] },
				],
			},
		],
	},
	image: { type: 'image', attrs: { src: '/uploads/a.png', alt: 'a' } },
	horizontalRule: { type: 'horizontalRule' },
	mermaidBlock: { type: 'mermaidBlock', attrs: { source: 'flowchart LR\n A-->B' } },
	bold: para(text('b', [{ type: 'bold' }])),
	italic: para(text('i', [{ type: 'italic' }])),
	strike: para(text('s', [{ type: 'strike' }])),
	code: para(text('c', [{ type: 'code' }])),
	link: para(text('l', [{ type: 'link', attrs: { href: 'https://example.com' } }])),
};

const CONTROL_SURVIVORS = [
	'heading',
	'blockquote',
	'bulletList',
	'taskList',
	'codeBlock',
	'table',
	'image',
	'horizontalRule',
	'mermaidBlock',
	'bold',
	'italic',
	'strike',
	'code',
	'link',
];

/** Does `type` (node or mark) still exist after a Markdown round-trip? */
function survivesRoundTrip(type: string): boolean {
	const doc = wrap(SAMPLES[type]);
	let back: unknown;
	try {
		back = markdownToTiptapJson(tiptapJsonToMarkdown(doc as object));
	} catch {
		return false;
	}
	let found = false;
	const walk = (node: unknown): void => {
		if (found || !node || typeof node !== 'object') return;
		const n = node as { type?: unknown; marks?: unknown[]; content?: unknown[] };
		if (n.type === type) found = true;
		if (
			!found &&
			Array.isArray(n.marks) &&
			n.marks.some((m) => (m as { type?: string })?.type === type)
		)
			found = true;
		if (!found && Array.isArray(n.content)) n.content.forEach(walk);
	};
	walk(back);
	return found;
}

describe('MARKDOWN_LOSSY list is self-validating', () => {
	for (const type of [...MARKDOWN_LOSSY_NODES, ...MARKDOWN_LOSSY_MARKS]) {
		it(`${type} really is lost in a Markdown round-trip`, () => {
			expect(SAMPLES[type], `no sample document for ${type}`).toBeDefined();
			expect(survivesRoundTrip(type)).toBe(false);
		});
	}

	for (const type of CONTROL_SURVIVORS) {
		it(`${type} survives and must NOT be listed as lossy`, () => {
			expect(survivesRoundTrip(type)).toBe(true);
			expect([...MARKDOWN_LOSSY_NODES, ...MARKDOWN_LOSSY_MARKS]).not.toContain(type);
		});
	}
});

describe('findLossyNodes', () => {
	it('returns nothing for a plain document', () => {
		const doc = { type: 'doc', content: [para(text('hello')), SAMPLES.heading] };
		expect(findLossyNodes(doc)).toEqual([]);
		expect(isMarkdownLossless(doc)).toBe(true);
	});

	it('finds nested lossy marks, sorted and de-duplicated', () => {
		// Since MD-1…MD-9 only comment anchors remain structurally lossy; callouts
		// and math now round-trip, so they must NOT be reported here any more.
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'callout',
					attrs: { type: 'info' },
					content: [
						para(text('a', [{ type: 'commentMark', attrs: { commentId: 'c1' } }])),
						{ type: 'blockMath', attrs: { latex: 'x' } },
					],
				},
				{
					type: 'callout',
					attrs: { type: 'warning' },
					content: [
						para(text('b', [{ type: 'commentMark', attrs: { commentId: 'c2' } }])),
					],
				},
			],
		};
		expect(findLossyNodes(doc)).toEqual(['commentMark']);
		expect(isMarkdownLossless(doc)).toBe(false);
	});

	it('finds marks inside table cells (deep traversal)', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'table',
					content: [
						{
							type: 'tableRow',
							content: [
								{
									type: 'tableCell',
									attrs: {},
									content: [
										para(
											text('x', [
												{ type: 'commentMark', attrs: { commentId: 'c' } },
											])
										),
									],
								},
							],
						},
					],
				},
			],
		};
		expect(findLossyNodes(doc)).toEqual(['commentMark']);
	});

	it('tolerates malformed input', () => {
		expect(findLossyNodes(null)).toEqual([]);
		expect(findLossyNodes({ content: [null, 'x', { marks: [null] }] })).toEqual([]);
		expect(
			findLossyNodes({
				type: 'paragraph',
				marks: [{ type: 'commentMark' }],
				content: 'not-an-array',
			})
		).toEqual(['commentMark']);
	});
});

// Critic-pass regressions: a type list alone cannot see these.
describe('analyzeMarkdownFidelity — real round-trip damage', () => {
	it('HOCH-1: detects text dropped by a merged (colspan) table cell', () => {
		const cell = (t: string, attrs: Record<string, unknown> = {}) => ({
			type: 'tableCell',
			attrs,
			content: [para(text(t))],
		});
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'table',
					content: [
						{
							type: 'tableRow',
							content: [
								{
									type: 'tableHeader',
									attrs: { colspan: 2 },
									content: [para(text('Quartal'))],
								},
							],
						},
						{ type: 'tableRow', content: [cell('Umsatz'), cell('1.200.000 EUR')] },
					],
				},
			],
		};
		// The old type-only check saw nothing here.
		expect(findLossyNodes(doc)).toEqual([]);
		const fidelity = analyzeMarkdownFidelity(doc);
		expect(fidelity.lossless).toBe(false);
		expect(fidelity.textLoss).toBe(true);
	});

	it('MITTEL-1: detects prose that would GAIN structure on the way back', () => {
		for (const prose of ['# nicht als Überschrift gemeint', '- kein Listenpunkt']) {
			const doc = { type: 'doc', content: [para(text(prose))] };
			expect(analyzeMarkdownFidelity(doc).lossless).toBe(false);
		}
	});

	it('MITTEL-2: attribute-only loss (image dimensions) is deliberately tolerated', () => {
		// Width/height do not survive Markdown — but blocking on that would stop
		// every push of every document containing an image. The guard protects
		// CONTENT (nodes, text, structure), not cosmetic attributes; the limit is
		// documented in the audit doc.
		const doc = {
			type: 'doc',
			content: [{ type: 'image', attrs: { src: '/a.png', width: 420, height: 260 } }],
		};
		expect(analyzeMarkdownFidelity(doc).lossless).toBe(true);
	});

	it('still reports plain documents as lossless', () => {
		const doc = {
			type: 'doc',
			content: [
				{ type: 'heading', attrs: { level: 2, id: 'x' }, content: [text('Titel')] },
				para(text('Ein ganz normaler Absatz.')),
				{ type: 'bulletList', content: [{ type: 'listItem', content: [para(text('A'))] }] },
			],
		};
		const fidelity = analyzeMarkdownFidelity(doc);
		expect(fidelity).toMatchObject({ lossless: true, missingTypes: [], textLoss: false });
	});

	it('does not crash on malformed input', () => {
		// Structurally broken JSON cannot come from the DB (the column is schema
		// validated); the guard just must not throw. A round-trip that DOES throw
		// is treated as lossy inside analyzeMarkdownFidelity (fail-closed).
		expect(() => analyzeMarkdownFidelity({ type: 'doc', content: 'nonsense' })).not.toThrow();
		expect(() => analyzeMarkdownFidelity(null)).not.toThrow();
	});
});

// NIEDRIG-2: the list must be checked against the SCHEMA, not just against itself.
describe('lossy list vs. the actual editor schema', () => {
	it('covers every schema node/mark that fails the round-trip', () => {
		const schema = getEditorSchema();
		const listed = new Set<string>([...MARKDOWN_LOSSY_NODES, ...MARKDOWN_LOSSY_MARKS]);
		const untested = [...Object.keys(schema.nodes), ...Object.keys(schema.marks)].filter(
			(type) => !SAMPLES[type] && !listed.has(type)
		);
		// Structural/leaf types without a standalone sample are covered via their
		// parents (listItem/tableRow/…); everything else must have a sample.
		const expectedWithoutSample = [
			'doc',
			'text',
			'listItem',
			'tableRow',
			'tableCell',
			'tableHeader',
			'taskItem',
			'hardBreak',
			'paragraph',
			'orderedList',
			'footnote',
			'footnoteReference',
			'footnotes',
			'highlight',
			'subscript',
			'superscript',
			'headingId',
		];
		expect(untested.filter((t) => !expectedWithoutSample.includes(t))).toEqual([]);
	});

	it('deep documents do not blow the stack (iterative walk)', () => {
		let node: Record<string, unknown> = { type: 'paragraph', content: [text('deep')] };
		for (let i = 0; i < 20_000; i += 1) node = { type: 'blockquote', content: [node] };
		expect(() => findLossyNodes({ type: 'doc', content: [node] })).not.toThrow();
	});
});

// Regression: the guard must not fire on ordinary documents. A top-level image
// is wrapped in a paragraph by the parser, which the first version counted as
// "structure was added" — blocking every Obsidian push of a document with an
// image, and with an empty reason list at that.
describe('analyzeMarkdownFidelity — no false alarms on ordinary documents', () => {
	const ordinary: Array<[string, unknown]> = [
		['plain text', { type: 'doc', content: [para(text('Hallo'))] }],
		[
			'top-level image',
			{ type: 'doc', content: [{ type: 'image', attrs: { src: '/a.png', alt: 'x' } }] },
		],
		[
			'text plus image',
			{
				type: 'doc',
				content: [para(text('Bild folgt')), { type: 'image', attrs: { src: '/a.png' } }],
			},
		],
		['bullet list', { type: 'doc', content: [SAMPLES.bulletList] }],
		['task list', { type: 'doc', content: [SAMPLES.taskList] }],
		[
			'table with header and body row',
			{
				type: 'doc',
				content: [
					{
						type: 'table',
						content: [
							{
								type: 'tableRow',
								content: [
									{ type: 'tableHeader', attrs: {}, content: [para(text('H1'))] },
									{ type: 'tableHeader', attrs: {}, content: [para(text('H2'))] },
								],
							},
							{
								type: 'tableRow',
								content: [
									{ type: 'tableCell', attrs: {}, content: [para(text('A'))] },
									{ type: 'tableCell', attrs: {}, content: [para(text('B'))] },
								],
							},
						],
					},
				],
			},
		],
		['code block', { type: 'doc', content: [SAMPLES.codeBlock] }],
		['mermaid diagram', { type: 'doc', content: [SAMPLES.mermaidBlock] }],
		['heading with anchor', { type: 'doc', content: [SAMPLES.heading] }],
		['blockquote', { type: 'doc', content: [SAMPLES.blockquote] }],
	];

	for (const [name, doc] of ordinary) {
		it(`${name} is reported lossless`, () => {
			expect(analyzeMarkdownFidelity(doc).lossless).toBe(true);
		});
	}
});
