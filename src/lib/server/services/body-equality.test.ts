import { describe, it, expect } from 'vitest';
import { prosemirrorJSONToYDoc, yDocToProsemirrorJSON } from 'y-prosemirror';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { bodiesEqual, stableStringify } from './body-equality';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...content: unknown[]) => ({ type: 'doc', content });

describe('stableStringify', () => {
	it('should not depend on key order', () => {
		expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(
			stableStringify({ a: { c: 3, d: 2 }, b: 1 })
		);
	});

	it('should keep array order', () => {
		expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
	});
});

describe('bodiesEqual', () => {
	const equal: Array<[string, unknown, unknown]> = [
		['same document', doc(para('a')), doc(para('a'))],
		[
			'different key order (jsonb sorts keys, the editor does not)',
			{
				content: [{ content: [{ text: 'a', type: 'text' }], type: 'paragraph' }],
				type: 'doc',
			},
			doc(para('a')),
		],
		[
			'null attributes the Yjs projection adds',
			doc({ ...para('a'), attrs: { textAlign: null } }),
			doc(para('a')),
		],
		['empty attrs and marks', doc({ ...para('a'), attrs: {}, marks: [] }), doc(para('a'))],
		['null and an empty document', null, doc()],
		['null and a document with one empty paragraph', null, doc({ type: 'paragraph' })],
		['undefined and null', undefined, null],
		[
			'empty paragraph with and without an empty content array',
			doc({ type: 'paragraph', content: [] }),
			doc({ type: 'paragraph' }),
		],
	];

	const different: Array<[string, unknown, unknown]> = [
		['different text', doc(para('a')), doc(para('b'))],
		['an added paragraph', doc(para('a')), doc(para('a'), para('b'))],
		['different block order', doc(para('a'), para('b')), doc(para('b'), para('a'))],
		[
			'a changed attribute',
			doc({ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'a' }] }),
			doc({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'a' }] }),
		],
		[
			'an added mark',
			doc({
				type: 'paragraph',
				content: [{ type: 'text', text: 'a', marks: [{ type: 'bold' }] }],
			}),
			doc(para('a')),
		],
		['null and a document with text', null, doc(para('a'))],
		[
			'two empty paragraphs and nothing',
			doc({ type: 'paragraph' }, { type: 'paragraph' }),
			null,
		],
	];

	it.each(equal)('should treat %s as equal', (_label, a, b) => {
		expect(bodiesEqual(a, b)).toBe(true);
		expect(bodiesEqual(b, a)).toBe(true);
	});

	it.each(different)('should tell %s apart', (_label, a, b) => {
		expect(bodiesEqual(a, b)).toBe(false);
		expect(bodiesEqual(b, a)).toBe(false);
	});
});

describe('bodiesEqual against the projection from Yjs', () => {
	/** What the store projects from a body loaded into the editor. */
	function throughYjs(body: Record<string, unknown>): Record<string, unknown> {
		const ydoc = prosemirrorJSONToYDoc(getEditorSchema(), body, 'prosemirror');
		try {
			return yDocToProsemirrorJSON(ydoc, 'prosemirror');
		} finally {
			ydoc.destroy();
		}
	}

	const text = (t: string, marks?: unknown[]) => ({
		type: 'text',
		text: t,
		...(marks ? { marks } : {}),
	});

	// Bodies as Markdown import, MCP and REST write them: default attributes left out.
	const legacy: Array<[string, Record<string, unknown>]> = [
		[
			'a table',
			doc({
				type: 'table',
				content: [
					{
						type: 'tableRow',
						content: [
							{ type: 'tableHeader', content: [para('Head')] },
							{ type: 'tableCell', content: [para('Cell')] },
						],
					},
				],
			}),
		],
		[
			'a task list',
			doc({
				type: 'taskList',
				content: [{ type: 'taskItem', content: [para('Todo')] }],
			}),
		],
		[
			'an ordered list',
			doc({
				type: 'orderedList',
				content: [{ type: 'listItem', content: [para('First')] }],
			}),
		],
		[
			'a link',
			doc({
				type: 'paragraph',
				content: [text('site', [{ type: 'link', attrs: { href: 'https://example.com' } }])],
			}),
		],
		['a heading', doc({ type: 'heading', attrs: { level: 2 }, content: [text('Title')] })],
		['a callout', doc({ type: 'callout', content: [para('Note')] })],
		['a code block', doc({ type: 'codeBlock', content: [text('x = 1')] })],
	];

	it.each(legacy)('should treat %s without default attributes as unchanged', (_label, body) => {
		expect(bodiesEqual(body, throughYjs(body))).toBe(true);
	});

	it('should still see a change to an attribute', () => {
		const unchecked = doc({
			type: 'taskList',
			content: [{ type: 'taskItem', content: [para('Todo')] }],
		});
		const checked = doc({
			type: 'taskList',
			content: [{ type: 'taskItem', attrs: { checked: true }, content: [para('Todo')] }],
		});

		expect(bodiesEqual(unchecked, throughYjs(checked))).toBe(false);
	});

	it('should still compare a body the schema does not accept', () => {
		const foreign = doc({ type: 'unknownNode', content: [para('x')] });

		expect(bodiesEqual(foreign, foreign)).toBe(true);
		expect(bodiesEqual(foreign, doc(para('x')))).toBe(false);
	});
});
