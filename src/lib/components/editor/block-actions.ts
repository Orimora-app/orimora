import { Extension } from '@tiptap/core';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';

/**
 * Block-level actions for the editor right-click context menu: duplicate and
 * delete the top-level block under the pointer. The pure movers are DOM-free and
 * unit-testable (mirroring `block-move.ts`); the TipTap extension exposes them as
 * commands that take a document position (resolved from the right-click coords by
 * `EditorContextMenu`).
 *
 * v1 scope: TOP-LEVEL blocks only (direct children of the doc), consistent with
 * `block-move`. A position inside a list/table targets the whole list/table.
 */

interface TopLevelBlock {
	/** Index of the block among the doc's direct children. */
	index: number;
	/** Start position of the block in the document. */
	start: number;
	node: ProseMirrorNode;
}

/** Start position (in the doc) of the top-level block at `index`. */
function topLevelBlockStart(doc: ProseMirrorNode, index: number): number {
	let pos = 0;
	for (let k = 0; k < index; k++) pos += doc.child(k).nodeSize;
	return pos;
}

/** Resolve the top-level block containing `pos`, or `null` if there is none. */
export function topLevelBlockAt(state: EditorState, pos: number): TopLevelBlock | null {
	if (pos < 0 || pos > state.doc.content.size) return null;
	const $pos = state.doc.resolve(pos);
	if ($pos.depth < 1) return null;
	const index = $pos.index(0);
	return {
		index,
		start: topLevelBlockStart(state.doc, index),
		node: state.doc.child(index),
	};
}

/**
 * A heading carries an optional `id` anchor (see `heading-id.ts`). Duplicating it
 * verbatim would create a second element with the same id, breaking deep links
 * and the table of contents — so the copy drops the id.
 */
function cloneForInsert(node: ProseMirrorNode): ProseMirrorNode {
	if (node.type.name === 'heading' && node.attrs.id) {
		return node.type.create({ ...node.attrs, id: null }, node.content, node.marks);
	}
	return node;
}

/**
 * Pure (DOM-free, unit-testable): returns a transaction that inserts a copy of
 * the top-level block at `pos` directly after it, with the caret moved into the
 * copy. Returns `null` when no block is found. The caller dispatches it.
 */
export function duplicateTopLevelBlockAt(state: EditorState, pos: number): Transaction | null {
	const block = topLevelBlockAt(state, pos);
	if (!block) return null;
	const insertPos = block.start + block.node.nodeSize;
	const tr = state.tr.insert(insertPos, cloneForInsert(block.node));
	const sel = TextSelection.near(tr.doc.resolve(Math.min(insertPos + 1, tr.doc.content.size)), 1);
	tr.setSelection(sel).scrollIntoView();
	return tr;
}

/**
 * Pure (DOM-free, unit-testable): returns a transaction that deletes the
 * top-level block at `pos`. Returns `null` when no block is found, or when it is
 * the document's only block (ProseMirror requires at least one block — deleting
 * the last one would yield an invalid empty doc; callers should disable the
 * action instead). The caller dispatches it.
 */
export function deleteTopLevelBlockAt(state: EditorState, pos: number): Transaction | null {
	const block = topLevelBlockAt(state, pos);
	if (!block) return null;
	if (state.doc.childCount <= 1) return null;
	return state.tr.delete(block.start, block.start + block.node.nodeSize);
}

/**
 * Turns heading text into a URL-safe anchor slug. Unicode letters/numbers are
 * kept (so "Über uns" → "über-uns", not "ber-uns"); every other run collapses to
 * a single hyphen. Falls back to `section` for empty/punctuation-only headings.
 */
export function slugifyHeading(text: string): string {
	const slug = text
		.toLowerCase()
		.trim()
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-+|-+$/g, '');
	return slug || 'section';
}

/** All heading `id` anchors currently present in the document. */
export function collectHeadingIds(doc: ProseMirrorNode): Set<string> {
	const ids = new Set<string>();
	doc.descendants((node) => {
		if (node.type.name === 'heading' && typeof node.attrs.id === 'string') {
			ids.add(node.attrs.id);
		}
	});
	return ids;
}

/** Returns `base` if free, otherwise `base-2`, `base-3`, … against `taken`. */
export function ensureUniqueId(base: string, taken: Set<string>): string {
	if (!taken.has(base)) return base;
	let n = 2;
	while (taken.has(`${base}-${n}`)) n++;
	return `${base}-${n}`;
}

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		blockActions: {
			/** Duplicate the top-level block containing document position `pos`. */
			duplicateBlockAt: (pos: number) => ReturnType;
			/** Delete the top-level block containing document position `pos`. */
			deleteBlockAt: (pos: number) => ReturnType;
		};
	}
}

export const BlockActions = Extension.create({
	name: 'blockActions',

	addCommands() {
		const run =
			(fn: (state: EditorState, pos: number) => Transaction | null, pos: number) =>
			({ state, dispatch }: { state: EditorState; dispatch?: (tr: Transaction) => void }) => {
				const tr = fn(state, pos);
				if (!tr) return false;
				dispatch?.(tr);
				return true;
			};
		return {
			duplicateBlockAt: (pos: number) => run(duplicateTopLevelBlockAt, pos),
			deleteBlockAt: (pos: number) => run(deleteTopLevelBlockAt, pos),
		};
	},
});
