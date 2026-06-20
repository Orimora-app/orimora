import { Extension } from '@tiptap/core';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';

/**
 * Block reordering — move the top-level block containing the selection up/down by
 * swapping it with its adjacent sibling. This is the keyboard-/button-accessible
 * path for reordering (WCAG: a drag handle alone is not enough) and the shared
 * core the future pragmatic-dnd drag handle reuses for its drop transaction.
 * See audit/2026-06-20-editor-block-drag-design.md.
 *
 * v1 scope: TOP-LEVEL blocks only (direct children of the doc). A selection
 * inside a list/table moves the whole list/table; nested reordering is phase 2.
 */

/** Start position (in the doc) of the top-level block at `index`. */
function topLevelBlockStart(doc: EditorState['doc'], index: number): number {
	let pos = 0;
	for (let k = 0; k < index; k++) pos += doc.child(k).nodeSize;
	return pos;
}

/**
 * Pure mover (DOM-free, unit-testable): moves the top-level block at `fromIndex`
 * so it lands **before** the block currently at `toIndex` (in original index
 * space; `toIndex === childCount` appends at the end). Returns `null` for a
 * no-op (same slot) or out-of-range. Shared by the keyboard swap and the drag
 * handle's drop. The caller dispatches the transaction.
 */
export function moveBlockToIndex(
	state: EditorState,
	fromIndex: number,
	toIndex: number
): Transaction | null {
	const doc = state.doc;
	const n = doc.childCount;
	if (fromIndex < 0 || fromIndex >= n) return null;
	if (toIndex < 0 || toIndex > n) return null;
	// Dropping before itself or right after itself is a no-op.
	if (toIndex === fromIndex || toIndex === fromIndex + 1) return null;

	const from = topLevelBlockStart(doc, fromIndex);
	const node = doc.child(fromIndex);
	const tr = state.tr.delete(from, from + node.nodeSize);

	// After the delete, indices above the removed block shift down by one.
	const insertIndex = toIndex > fromIndex ? toIndex - 1 : toIndex;
	const insertPos = topLevelBlockStart(tr.doc, insertIndex);
	tr.insert(insertPos, node);

	const sel = TextSelection.near(tr.doc.resolve(Math.min(insertPos + 1, tr.doc.content.size)), 1);
	tr.setSelection(sel).scrollIntoView();
	return tr;
}

/**
 * Pure mover (DOM-free, unit-testable): returns a transaction that swaps the
 * top-level block at the selection with its neighbor in `dir`, or `null` when the
 * move is impossible (no neighbor / at an edge). The caller dispatches it.
 */
export function moveTopLevelBlock(state: EditorState, dir: -1 | 1): Transaction | null {
	const { $from } = state.selection;
	if ($from.depth < 1) return null;
	const i = $from.index(0); // index of the top-level block containing the selection
	// up → land before the previous block (i-1); down → land after the next (i+2).
	return moveBlockToIndex(state, i, dir === -1 ? i - 1 : i + 2);
}

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		blockMove: {
			/** Move the top-level block at the selection up by one. */
			moveBlockUp: () => ReturnType;
			/** Move the top-level block at the selection down by one. */
			moveBlockDown: () => ReturnType;
		};
	}
}

export const BlockMove = Extension.create({
	name: 'blockMove',

	addCommands() {
		const run =
			(dir: -1 | 1) =>
			({ state, dispatch }: { state: EditorState; dispatch?: (tr: Transaction) => void }) => {
				const tr = moveTopLevelBlock(state, dir);
				if (!tr) return false;
				dispatch?.(tr);
				return true;
			};
		return {
			moveBlockUp: () => run(-1),
			moveBlockDown: () => run(1),
		};
	},

	addKeyboardShortcuts() {
		// Alt-Shift-Arrow (not plain Alt-Arrow): on macOS Option+Arrow is word
		// navigation inside contenteditable, which would clash.
		return {
			'Alt-Shift-ArrowUp': () => this.editor.commands.moveBlockUp(),
			'Alt-Shift-ArrowDown': () => this.editor.commands.moveBlockDown(),
		};
	},
});
