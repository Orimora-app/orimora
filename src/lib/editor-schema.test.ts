import { describe, it, expect } from 'vitest';
import { getSchema } from '@tiptap/core';
import { getEditorSchema } from './editor-schema';
import { serverExtensions } from './utils/markdown';

/**
 * Schema-drift guard. `getEditorSchema()` is what the Body-Command Port and the
 * collab initial-state build validate against; `serverExtensions` is what the
 * Markdown round-trip parses into. When they drift, documents using the missing
 * type stop being writable through MCP/REST ("no mark type X in this schema")
 * and their collab state cannot be built — which is exactly what happened with
 * highlight/subscript/superscript/headingId/footnote.
 */
describe('editor schema parity', () => {
	const editorSchema = getEditorSchema();
	const markdownSchema = getSchema(serverExtensions);

	it('knows every node the Markdown round-trip schema knows', () => {
		const missing = Object.keys(markdownSchema.nodes).filter((n) => !editorSchema.nodes[n]);
		expect(missing).toEqual([]);
	});

	it('knows every mark the Markdown round-trip schema knows', () => {
		const missing = Object.keys(markdownSchema.marks).filter((m) => !editorSchema.marks[m]);
		expect(missing).toEqual([]);
	});

	it('accepts documents using the previously missing types', () => {
		const cases: Record<string, unknown> = {
			highlight: { type: 'text', text: 'x', marks: [{ type: 'highlight' }] },
			subscript: { type: 'text', text: 'x', marks: [{ type: 'subscript' }] },
			superscript: { type: 'text', text: 'x', marks: [{ type: 'superscript' }] },
		};
		for (const [name, inline] of Object.entries(cases)) {
			const doc = { type: 'doc', content: [{ type: 'paragraph', content: [inline] }] };
			expect(() => editorSchema.nodeFromJSON(doc), name).not.toThrow();
		}
		const withAnchor = {
			type: 'doc',
			content: [
				{
					type: 'heading',
					attrs: { level: 2, id: 'a' },
					content: [{ type: 'text', text: 'H' }],
				},
			],
		};
		expect(editorSchema.nodeFromJSON(withAnchor).firstChild?.attrs.id).toBe('a');
	});
});
