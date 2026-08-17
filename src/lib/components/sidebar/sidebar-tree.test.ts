/**
 * Unit tests for sidebar-tree mutation helpers. These guard the optimistic
 * UI updates against subtle bugs (off-by-one indices after removal, ghost
 * docs, lost subtrees, accidental cycles).
 */

import { describe, it, expect } from 'vitest';
import {
	applyOptimisticDrop,
	cloneCollections,
	findDocLocation,
	insertRelativeTo,
	type CollectionWithDocs,
} from './sidebar-tree';
import type { DocumentItem } from './sidebar-types';

function doc(
	id: string,
	overrides: Partial<DocumentItem> = {},
	children: DocumentItem[] = []
): DocumentItem {
	return {
		id,
		title: id,
		emoji: null,
		collectionId: 'c1',
		parentDocumentId: null,
		publishedAt: null,
		sortOrder: 1000,
		children,
		...overrides,
	};
}

function tree(): CollectionWithDocs[] {
	return [
		{
			id: 'c1',
			documents: [
				doc('A', {}, [
					doc('A1', { parentDocumentId: 'A' }),
					doc('A2', { parentDocumentId: 'A' }),
				]),
				doc('B'),
				doc('C'),
			],
		},
		{
			id: 'c2',
			documents: [doc('X', { collectionId: 'c2' }), doc('Y', { collectionId: 'c2' })],
		},
	];
}

describe('cloneCollections', () => {
	it('returns a structurally identical but reference-distinct copy', () => {
		const original = tree();
		const cloned = cloneCollections(original);
		expect(cloned).toEqual(original);
		expect(cloned).not.toBe(original);
		expect(cloned[0]).not.toBe(original[0]);
		expect(cloned[0]!.documents).not.toBe(original[0]!.documents);
		expect(cloned[0]!.documents[0]).not.toBe(original[0]!.documents[0]);
		expect(cloned[0]!.documents[0]!.children).not.toBe(original[0]!.documents[0]!.children);
	});

	it('does not propagate later mutations back to the original', () => {
		const original = tree();
		const cloned = cloneCollections(original);
		cloned[0]!.documents.push(doc('Z'));
		cloned[0]!.documents[0]!.children.push(doc('A3'));
		expect(original[0]!.documents).toHaveLength(3);
		expect(original[0]!.documents[0]!.children).toHaveLength(2);
	});
});

describe('findDocLocation', () => {
	it('finds top-level docs', () => {
		const t = tree();
		const loc = findDocLocation(t, 'B');
		expect(loc?.collectionId).toBe('c1');
		expect(loc?.index).toBe(1);
		expect(loc?.doc.id).toBe('B');
	});

	it('finds nested docs', () => {
		const t = tree();
		const loc = findDocLocation(t, 'A1');
		expect(loc?.collectionId).toBe('c1');
		expect(loc?.index).toBe(0);
		expect(loc?.parentArray).toBe(t[0]!.documents[0]!.children);
	});

	it('finds docs in any collection', () => {
		const t = tree();
		const loc = findDocLocation(t, 'Y');
		expect(loc?.collectionId).toBe('c2');
		expect(loc?.index).toBe(1);
	});

	it('returns null for unknown ids', () => {
		expect(findDocLocation(tree(), 'nope')).toBeNull();
	});
});

describe('applyOptimisticDrop — reorder before/after (same parent)', () => {
	it('moves C before A', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'C', {
			type: 'reorder',
			targetId: 'A',
			position: 'before',
		});
		expect(next[0]!.documents.map((d) => d.id)).toEqual(['C', 'A', 'B']);
	});

	it('moves A after C', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'A', {
			type: 'reorder',
			targetId: 'C',
			position: 'after',
		});
		expect(next[0]!.documents.map((d) => d.id)).toEqual(['B', 'C', 'A']);
	});

	it('does not duplicate when source and target sit in the same array', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'A', {
			type: 'reorder',
			targetId: 'B',
			position: 'after',
		});
		expect(next[0]!.documents).toHaveLength(3);
		expect(next[0]!.documents.map((d) => d.id)).toEqual(['B', 'A', 'C']);
	});

	it('returns input unchanged when source equals target', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'A', {
			type: 'reorder',
			targetId: 'A',
			position: 'after',
		});
		expect(next).toBe(t);
	});

	it('returns input unchanged when source is missing', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'NOPE', {
			type: 'reorder',
			targetId: 'A',
			position: 'after',
		});
		expect(next).toBe(t);
	});
});

describe('applyOptimisticDrop — reorder cross-parent', () => {
	it('moves A1 out from under A and places it after B at root', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'A1', {
			type: 'reorder',
			targetId: 'B',
			position: 'after',
		});
		expect(next[0]!.documents.map((d) => d.id)).toEqual(['A', 'B', 'A1', 'C']);
		expect(next[0]!.documents[0]!.children.map((d) => d.id)).toEqual(['A2']);
		// Parent pointer must update so the next render reflects the new home
		const moved = next[0]!.documents.find((d) => d.id === 'A1');
		expect(moved?.parentDocumentId).toBeNull();
	});

	it('moves B into A as a child via "into"', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'B', {
			type: 'reorder',
			targetId: 'A',
			position: 'into',
		});
		expect(next[0]!.documents.map((d) => d.id)).toEqual(['A', 'C']);
		expect(next[0]!.documents[0]!.children.map((d) => d.id)).toEqual(['A1', 'A2', 'B']);
		const moved = next[0]!.documents[0]!.children.find((d) => d.id === 'B');
		expect(moved?.parentDocumentId).toBe('A');
	});
});

describe('applyOptimisticDrop — reorder cross-collection', () => {
	it('moves Y from c2 into A as child', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'Y', {
			type: 'reorder',
			targetId: 'A',
			position: 'into',
		});
		expect(next[1]!.documents.map((d) => d.id)).toEqual(['X']);
		expect(next[0]!.documents[0]!.children.map((d) => d.id)).toEqual(['A1', 'A2', 'Y']);
		const moved = next[0]!.documents[0]!.children.find((d) => d.id === 'Y');
		expect(moved?.collectionId).toBe('c1');
		expect(moved?.parentDocumentId).toBe('A');
	});

	it('moves a doc to root via collection-target drop', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'A1', { type: 'collection', collectionId: 'c2' });
		expect(next[0]!.documents[0]!.children.map((d) => d.id)).toEqual(['A2']);
		expect(next[1]!.documents.map((d) => d.id)).toEqual(['X', 'Y', 'A1']);
		const moved = next[1]!.documents.find((d) => d.id === 'A1');
		expect(moved?.collectionId).toBe('c2');
		expect(moved?.parentDocumentId).toBeNull();
	});

	it('returns input unchanged when target collection does not exist', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'A', { type: 'collection', collectionId: 'nope' });
		expect(next).toBe(t);
	});
});

describe('applyOptimisticDrop — cycle prevention', () => {
	it('blocks dropping a parent into its own descendant', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'A', {
			type: 'reorder',
			targetId: 'A1',
			position: 'into',
		});
		expect(next).toBe(t);
		// Tree is untouched
		expect(t[0]!.documents.map((d) => d.id)).toEqual(['A', 'B', 'C']);
		expect(t[0]!.documents[0]!.children.map((d) => d.id)).toEqual(['A1', 'A2']);
	});

	it('blocks reorder-after when target is a descendant of source', () => {
		const t = tree();
		const next = applyOptimisticDrop(t, 'A', {
			type: 'reorder',
			targetId: 'A1',
			position: 'after',
		});
		expect(next).toBe(t);
	});
});

describe('applyOptimisticDrop — does not mutate the input', () => {
	it('is safe to call repeatedly with the same input', () => {
		const t = tree();
		const snapshot = JSON.parse(JSON.stringify(t));
		applyOptimisticDrop(t, 'C', { type: 'reorder', targetId: 'A', position: 'before' });
		applyOptimisticDrop(t, 'B', { type: 'reorder', targetId: 'A', position: 'into' });
		applyOptimisticDrop(t, 'Y', { type: 'collection', collectionId: 'c1' });
		expect(JSON.parse(JSON.stringify(t))).toEqual(snapshot);
	});
});

describe('insertRelativeTo (collection reorder, indicator-true insertion)', () => {
	const order = ['A', 'B', 'C', 'D'];

	it('dragging DOWN with edge=bottom lands directly below the target', () => {
		expect(insertRelativeTo(order, 'A', 'C', 'bottom')).toEqual(['B', 'C', 'A', 'D']);
	});

	it('dragging UP with edge=bottom lands directly below the target (old code put it above)', () => {
		expect(insertRelativeTo(order, 'D', 'B', 'bottom')).toEqual(['A', 'B', 'D', 'C']);
	});

	it('dragging UP with edge=top lands directly above the target', () => {
		expect(insertRelativeTo(order, 'D', 'B', 'top')).toEqual(['A', 'D', 'B', 'C']);
	});

	it('edge=top on the first row makes position 1 reachable', () => {
		expect(insertRelativeTo(order, 'C', 'A', 'top')).toEqual(['C', 'A', 'B', 'D']);
	});

	it('no-ops (fresh copy) for self-drop and unknown ids', () => {
		expect(insertRelativeTo(order, 'B', 'B', 'top')).toEqual(order);
		expect(insertRelativeTo(order, 'X', 'B', 'top')).toEqual(order);
		expect(insertRelativeTo(order, 'B', 'X', 'bottom')).toEqual(order);
		expect(insertRelativeTo(order, 'B', 'C', 'top')).not.toBe(order);
	});
});
