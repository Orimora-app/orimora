import { describe, it, expect } from 'vitest';
import { EditorState } from '@tiptap/pm/state';
import { Schema, type Node as ProseMirrorNode } from '@tiptap/pm/model';
import {
	topLevelBlockAt,
	duplicateTopLevelBlockAt,
	deleteTopLevelBlockAt,
	slugifyHeading,
	collectHeadingIds,
	ensureUniqueId,
} from './block-actions';

// Minimal schema with a heading that carries the optional `id` anchor (mirrors
// heading-id.ts), so we can exercise the duplicate-strips-id behaviour.
const schema = new Schema({
	nodes: {
		doc: { content: 'block+' },
		paragraph: { group: 'block', content: 'inline*' },
		heading: {
			group: 'block',
			content: 'inline*',
			attrs: { level: { default: 1 }, id: { default: null } },
		},
		text: { group: 'inline' },
	},
	marks: {},
});

function para(text: string): ProseMirrorNode {
	return schema.node('paragraph', null, text ? [schema.text(text)] : []);
}

function stateOf(...blocks: ProseMirrorNode[]): EditorState {
	return EditorState.create({ schema, doc: schema.node('doc', null, blocks) });
}

/** Document position inside the top-level block at `index` (start + 1). */
function posInBlock(state: EditorState, index: number): number {
	let pos = 0;
	for (let k = 0; k < index; k++) pos += state.doc.child(k).nodeSize;
	return pos + 1;
}

/** Ordered top-level block texts. */
function order(state: EditorState): string[] {
	const out: string[] = [];
	state.doc.forEach((n) => out.push(n.textContent));
	return out;
}

describe('block-actions — topLevelBlockAt', () => {
	it('resolves the block containing a position', () => {
		const state = stateOf(para('A'), para('B'), para('C'));
		const block = topLevelBlockAt(state, posInBlock(state, 1));
		expect(block?.index).toBe(1);
		expect(block?.node.textContent).toBe('B');
	});

	it('returns null for an out-of-range position', () => {
		const state = stateOf(para('A'));
		expect(topLevelBlockAt(state, 9999)).toBeNull();
		expect(topLevelBlockAt(state, -1)).toBeNull();
	});
});

describe('block-actions — duplicateTopLevelBlockAt', () => {
	it('inserts a copy directly after the targeted block', () => {
		const state = stateOf(para('A'), para('B'), para('C'));
		const next = state.apply(duplicateTopLevelBlockAt(state, posInBlock(state, 1))!);
		expect(order(next)).toEqual(['A', 'B', 'B', 'C']);
	});

	it('moves the caret into the inserted copy', () => {
		const state = stateOf(para('A'), para('B'));
		const next = state.apply(duplicateTopLevelBlockAt(state, posInBlock(state, 0))!);
		expect(next.doc.child(next.selection.$from.index(0)).textContent).toBe('A');
		expect(next.selection.$from.index(0)).toBe(1); // the copy, not the original
	});

	it('strips the id when duplicating a heading (no duplicate anchors)', () => {
		const heading = schema.node('heading', { level: 2, id: 'intro' }, [schema.text('Intro')]);
		const state = stateOf(heading, para('body'));
		const next = state.apply(duplicateTopLevelBlockAt(state, posInBlock(state, 0))!);
		expect(next.doc.child(0).attrs.id).toBe('intro');
		expect(next.doc.child(1).attrs.id).toBeNull();
		expect(next.doc.child(1).attrs.level).toBe(2);
	});
});

describe('block-actions — deleteTopLevelBlockAt', () => {
	it('removes the targeted block', () => {
		const state = stateOf(para('A'), para('B'), para('C'));
		const next = state.apply(deleteTopLevelBlockAt(state, posInBlock(state, 1))!);
		expect(order(next)).toEqual(['A', 'C']);
	});

	it('refuses to delete the only block (would yield an invalid empty doc)', () => {
		const state = stateOf(para('only'));
		expect(deleteTopLevelBlockAt(state, posInBlock(state, 0))).toBeNull();
	});
});

describe('block-actions — heading anchor helpers', () => {
	it('slugifies heading text, keeping unicode letters', () => {
		expect(slugifyHeading('Hello World')).toBe('hello-world');
		expect(slugifyHeading('  Über uns!  ')).toBe('über-uns');
		expect(slugifyHeading('***')).toBe('section');
	});

	it('collects existing heading ids from the document', () => {
		const h1 = schema.node('heading', { level: 1, id: 'a' }, [schema.text('A')]);
		const h2 = schema.node('heading', { level: 2, id: 'b' }, [schema.text('B')]);
		const h3 = schema.node('heading', { level: 2, id: null }, [schema.text('C')]);
		const ids = collectHeadingIds(stateOf(h1, h2, h3).doc);
		expect([...ids].sort()).toEqual(['a', 'b']);
	});

	it('disambiguates a taken slug with a numeric suffix', () => {
		const taken = new Set(['intro', 'intro-2']);
		expect(ensureUniqueId('intro', taken)).toBe('intro-3');
		expect(ensureUniqueId('fresh', taken)).toBe('fresh');
	});
});
