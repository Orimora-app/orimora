import { describe, it, expect } from 'vitest';
import { tiptapJsonToMarkdown, markdownToTiptapJson } from '$lib/utils/markdown';
import {
	MARKDOWN_LOSSY_MARKS,
	MARKDOWN_LOSSY_NODES,
	findLossyNodes,
	isMarkdownLossless,
} from './markdown-fidelity';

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

	it('finds nested nodes and marks, sorted and de-duplicated', () => {
		const doc = {
			type: 'doc',
			content: [
				{
					type: 'callout',
					attrs: { variant: 'info' },
					content: [
						para(text('a', [{ type: 'underline' }])),
						{ type: 'blockMath', attrs: { latex: 'x' } },
					],
				},
				{ type: 'callout', attrs: { variant: 'warn' }, content: [para(text('b'))] },
			],
		};
		expect(findLossyNodes(doc)).toEqual(['blockMath', 'callout', 'underline']);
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
		expect(findLossyNodes({ type: 'callout', content: 'not-an-array' })).toEqual(['callout']);
	});
});
