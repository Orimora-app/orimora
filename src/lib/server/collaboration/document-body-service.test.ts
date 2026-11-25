import { describe, it, expect } from 'vitest';
import { getEditorSchema } from '#lib/editor-schema.ts';
import { ValidationError } from '../errors';
import {
	replaceContent,
	appendContent,
	prependContent,
	insertAfterHeadingContent,
	applyContentToYDoc,
	HeadingNotFoundError,
	type DocJson,
} from './document-body-service';

function p(text: string): DocJson {
	return { type: 'paragraph', content: [{ type: 'text', text }] };
}
function h(level: number, text: string): DocJson {
	return { type: 'heading', attrs: { level }, content: [{ type: 'text', text }] };
}
function doc(...nodes: DocJson[]): DocJson {
	return { type: 'doc', content: nodes };
}
/** Top-level node count of a doc JSON. */
function nodeCount(json: DocJson): number {
	return Array.isArray((json as { content?: unknown[] }).content)
		? (json as { content: unknown[] }).content.length
		: 0;
}

describe('body content transforms (pure)', () => {
	it('replaceContent returns the next body verbatim', () => {
		expect(replaceContent(doc(p('old')), doc(p('new')))).toEqual(doc(p('new')));
	});

	it('appendContent adds the chunk nodes after the existing body', () => {
		expect(appendContent(doc(p('a'), p('b')), doc(p('c')))).toEqual(
			doc(p('a'), p('b'), p('c'))
		);
	});

	it('prependContent adds the chunk nodes before the existing body', () => {
		expect(prependContent(doc(p('a')), doc(p('x'), p('y')))).toEqual(
			doc(p('x'), p('y'), p('a'))
		);
	});

	it('append/prepend treat an empty body gracefully', () => {
		expect(appendContent(doc(), doc(p('only')))).toEqual(doc(p('only')));
		expect(prependContent(doc(), doc(p('only')))).toEqual(doc(p('only')));
	});

	it('insertAfterHeadingContent inserts directly after the matched heading', () => {
		const current = doc(p('intro'), h(2, 'Tasks'), p('tail'));
		const result = insertAfterHeadingContent(current, 'tasks', doc(p('new')));
		expect(result).toEqual(doc(p('intro'), h(2, 'Tasks'), p('new'), p('tail')));
	});

	it('insertAfterHeadingContent matches case-insensitively and trimmed', () => {
		const current = doc(h(1, 'Notes'));
		const result = insertAfterHeadingContent(current, '  NOTES ', doc(p('x')));
		expect(result).toEqual(doc(h(1, 'Notes'), p('x')));
	});

	it('insertAfterHeadingContent throws HeadingNotFoundError when no heading matches', () => {
		expect(() => insertAfterHeadingContent(doc(p('a')), 'Missing', doc(p('x')))).toThrow(
			HeadingNotFoundError
		);
	});
});

// C5: round-trip fidelity through the CRDT. applyContentToYDoc must apply the
// mutation to the live Y.Doc and project back a body matching the intent, with
// no loss — proven against a plain Y.Doc (no Hocuspocus / DB needed).
describe('applyContentToYDoc (CRDT round-trip)', () => {
	it('appends to an existing Y.Doc body and projects the merged result', async () => {
		const schema = getEditorSchema();
		const ypm = await import('y-prosemirror');
		const ydoc = ypm.prosemirrorJSONToYDoc(schema, doc(p('hello')), 'prosemirror');

		let projected = { content: {} as DocJson, text: '' };
		ydoc.transact(() => {
			projected = applyContentToYDoc(ydoc, ypm, schema, (current) =>
				appendContent(current, doc(p('world')))
			);
		});

		expect(nodeCount(projected.content)).toBe(2);
		expect(projected.text).toContain('hello');
		expect(projected.text).toContain('world');
	});

	it('replaces the whole Y.Doc body', async () => {
		const schema = getEditorSchema();
		const ypm = await import('y-prosemirror');
		const ydoc = ypm.prosemirrorJSONToYDoc(
			schema,
			doc(p('old one'), p('old two')),
			'prosemirror'
		);

		let projected = { content: {} as DocJson, text: '' };
		ydoc.transact(() => {
			projected = applyContentToYDoc(ydoc, ypm, schema, (current) =>
				replaceContent(current, doc(p('fresh')))
			);
		});

		expect(nodeCount(projected.content)).toBe(1);
		expect(projected.text).toContain('fresh');
		expect(projected.text).not.toContain('old');
	});

	it('throws ValidationError on schema-invalid content (mapped to 422, not 500)', async () => {
		const schema = getEditorSchema();
		const ypm = await import('y-prosemirror');
		const ydoc = ypm.prosemirrorJSONToYDoc(schema, doc(p('base')), 'prosemirror');
		// Well-formed JSON but an unknown node type — nodeFromJSON throws; the Port
		// must surface it as a ValidationError, before any Yjs mutation.
		expect(() =>
			applyContentToYDoc(ydoc, ypm, schema, () => ({
				type: 'doc',
				content: [{ type: 'totally_unknown_node' }],
			}))
		).toThrow(ValidationError);
	});
});
