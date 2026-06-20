import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { Schema } from '@tiptap/pm/model';
import { moveTopLevelBlock, moveBlockToIndex } from './block-move';

// Minimal schema (DOM-free) — moveTopLevelBlock is schema-agnostic, it only reads
// state.doc / selection, so a doc of paragraphs is enough to exercise it.
const schema = new Schema({
	nodes: {
		doc: { content: 'block+' },
		paragraph: { group: 'block', content: 'inline*' },
		text: { group: 'inline' },
	},
	marks: {},
});

/** Build a doc of paragraphs from the given texts. */
function docOf(...texts: string[]) {
	return schema.node(
		'doc',
		null,
		texts.map((t) => schema.node('paragraph', null, t ? [schema.text(t)] : []))
	);
}

/** EditorState with the caret inside the block at `blockIndex`. */
function caretInBlock(blockIndex: number, ...texts: string[]): EditorState {
	const doc = docOf(...texts);
	let pos = 0;
	for (let k = 0; k < blockIndex; k++) pos += doc.child(k).nodeSize;
	const base = EditorState.create({ schema, doc });
	return base.apply(base.tr.setSelection(TextSelection.near(base.doc.resolve(pos + 1))));
}

/** Ordered top-level block texts. */
function order(state: EditorState): string[] {
	const out: string[] = [];
	state.doc.forEach((n) => out.push(n.textContent));
	return out;
}

/** Index of the top-level block holding the caret. */
function caretBlockIndex(state: EditorState): number {
	return state.selection.$from.index(0);
}

describe('block-move — moveTopLevelBlock (N-?, editor block reorder)', () => {
	it('moves a middle block up (swaps with previous)', () => {
		const state = caretInBlock(1, 'A', 'B', 'C');
		const tr = moveTopLevelBlock(state, -1)!;
		expect(tr).not.toBeNull();
		expect(order(state.apply(tr))).toEqual(['B', 'A', 'C']);
	});

	it('moves a middle block down (swaps with next)', () => {
		const state = caretInBlock(1, 'A', 'B', 'C');
		const next = state.apply(moveTopLevelBlock(state, 1)!);
		expect(order(next)).toEqual(['A', 'C', 'B']);
	});

	it('returns null at the top edge (cannot move first block up)', () => {
		const state = caretInBlock(0, 'A', 'B', 'C');
		expect(moveTopLevelBlock(state, -1)).toBeNull();
	});

	it('returns null at the bottom edge (cannot move last block down)', () => {
		const state = caretInBlock(2, 'A', 'B', 'C');
		expect(moveTopLevelBlock(state, 1)).toBeNull();
	});

	it('keeps the caret on the moved block (selection follows)', () => {
		const state = caretInBlock(1, 'A', 'B', 'C'); // caret in "B"
		const next = state.apply(moveTopLevelBlock(state, -1)!); // B now at index 0
		expect(caretBlockIndex(next)).toBe(0);
		expect(next.doc.child(caretBlockIndex(next)).textContent).toBe('B');
	});

	it('is reversible (down then up restores order + caret)', () => {
		const start = caretInBlock(0, 'A', 'B', 'C'); // caret in "A"
		const down = start.apply(moveTopLevelBlock(start, 1)!); // [B, A, C], caret in A @1
		const up = down.apply(moveTopLevelBlock(down, -1)!); // back to [A, B, C], caret in A @0
		expect(order(up)).toEqual(['A', 'B', 'C']);
		expect(up.doc.child(caretBlockIndex(up)).textContent).toBe('A');
	});
});

describe('block-move — moveBlockToIndex (drag-handle drop)', () => {
	it('moves a block far down to an arbitrary index', () => {
		const state = caretInBlock(0, 'A', 'B', 'C', 'D'); // move A before D
		const next = state.apply(moveBlockToIndex(state, 0, 3)!);
		expect(order(next)).toEqual(['B', 'C', 'A', 'D']);
	});

	it('moves a block to the very end (toIndex === childCount)', () => {
		const state = caretInBlock(0, 'A', 'B', 'C');
		const next = state.apply(moveBlockToIndex(state, 0, 3)!);
		expect(order(next)).toEqual(['B', 'C', 'A']);
	});

	it('moves a block up to the front', () => {
		const state = caretInBlock(0, 'A', 'B', 'C', 'D'); // move D (i=3) before A (to=0)
		const next = state.apply(moveBlockToIndex(state, 3, 0)!);
		expect(order(next)).toEqual(['D', 'A', 'B', 'C']);
	});

	it('is a no-op when dropping into its own slot (before itself or right after)', () => {
		const state = caretInBlock(0, 'A', 'B', 'C');
		expect(moveBlockToIndex(state, 1, 1)).toBeNull(); // before itself
		expect(moveBlockToIndex(state, 1, 2)).toBeNull(); // right after itself
	});

	it('returns null for out-of-range indices', () => {
		const state = caretInBlock(0, 'A', 'B', 'C');
		expect(moveBlockToIndex(state, -1, 0)).toBeNull();
		expect(moveBlockToIndex(state, 3, 0)).toBeNull();
		expect(moveBlockToIndex(state, 0, 4)).toBeNull();
	});

	it('keeps the caret on the moved block', () => {
		const state = caretInBlock(0, 'A', 'B', 'C', 'D');
		const next = state.apply(moveBlockToIndex(state, 0, 3)!); // A → index 2
		expect(next.doc.child(caretBlockIndex(next)).textContent).toBe('A');
	});
});
