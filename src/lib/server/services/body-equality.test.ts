import { describe, it, expect } from 'vitest';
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
