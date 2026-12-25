import { describe, expect, it, vi } from 'vitest';
import { buildDocumentMenuItems, type DocumentMenuActions } from './buildDocumentMenuItems';

const doc = { id: 'doc-1', title: 'Hello' };

function actions(overrides: Partial<DocumentMenuActions> = {}): DocumentMenuActions {
	return {
		canWrite: true,
		onDuplicate: vi.fn(),
		onArchive: vi.fn(),
		onTrash: vi.fn(),
		onOpenNewTab: vi.fn(),
		...overrides,
	};
}

describe('buildDocumentMenuItems', () => {
	it('exposes write items + separator + open-new-tab when canWrite=true', () => {
		const items = buildDocumentMenuItems(doc, actions({ canWrite: true }));
		const ids = items.map((i) => i.id);
		expect(ids).toEqual(['duplicate', 'archive', 'trash', 'sep-write', 'open-new-tab']);
	});

	it('hides write items + separator when canWrite=false', () => {
		const items = buildDocumentMenuItems(doc, actions({ canWrite: false }));
		const ids = items.map((i) => i.id);
		expect(ids).toEqual(['open-new-tab']);
		expect(items.find((i) => i.type === 'separator')).toBeUndefined();
	});

	it('marks trash item as destructive', () => {
		const items = buildDocumentMenuItems(doc, actions({ canWrite: true }));
		const trash = items.find((i) => i.id === 'trash');
		expect(trash?.type).toBe('item');
		if (trash?.type !== 'item') throw new Error('unreachable');
		expect(trash.destructive).toBe(true);
	});

	it('forwards doc.id to action callbacks', () => {
		const onDuplicate = vi.fn();
		const onArchive = vi.fn();
		const onTrash = vi.fn();
		const items = buildDocumentMenuItems(
			doc,
			actions({ canWrite: true, onDuplicate, onArchive, onTrash })
		);

		for (const item of items) {
			if (item.type === 'item') item.onSelect();
		}

		expect(onDuplicate).toHaveBeenCalledWith('doc-1');
		expect(onArchive).toHaveBeenCalledWith('doc-1');
		expect(onTrash).toHaveBeenCalledWith('doc-1', 'Hello');
	});

	it('uses custom onOpenNewTab handler instead of window.open when provided', () => {
		const onOpenNewTab = vi.fn();
		const items = buildDocumentMenuItems(doc, actions({ canWrite: false, onOpenNewTab }));
		const open = items[0];
		if (open?.type !== 'item') throw new Error('unreachable');
		open.onSelect();
		expect(onOpenNewTab).toHaveBeenCalledWith('doc-1');
	});

	it('supports null titles', () => {
		const onTrash = vi.fn();
		const items = buildDocumentMenuItems(
			{ id: 'doc-2', title: null },
			actions({ canWrite: true, onTrash })
		);
		const trash = items.find((i) => i.id === 'trash');
		if (trash?.type !== 'item') throw new Error('unreachable');
		trash.onSelect();
		expect(onTrash).toHaveBeenCalledWith('doc-2', null);
	});

	it('omits save-as-template when onSaveAsTemplate is not provided', () => {
		const items = buildDocumentMenuItems(doc, actions({ canWrite: true }));
		expect(items.find((i) => i.id === 'save-as-template')).toBeUndefined();
	});

	it('adds save-as-template between archive and trash when handler is provided', () => {
		const onSaveAsTemplate = vi.fn();
		const items = buildDocumentMenuItems(doc, actions({ canWrite: true, onSaveAsTemplate }));
		const ids = items.map((i) => i.id);
		expect(ids).toEqual([
			'duplicate',
			'archive',
			'save-as-template',
			'trash',
			'sep-write',
			'open-new-tab',
		]);
		const save = items.find((i) => i.id === 'save-as-template');
		if (save?.type !== 'item') throw new Error('unreachable');
		save.onSelect();
		expect(onSaveAsTemplate).toHaveBeenCalledWith('doc-1');
	});

	it('hides save-as-template when canWrite=false even if handler provided', () => {
		const items = buildDocumentMenuItems(
			doc,
			actions({ canWrite: false, onSaveAsTemplate: vi.fn() })
		);
		expect(items.find((i) => i.id === 'save-as-template')).toBeUndefined();
	});

	it('every item has a stable testid', () => {
		const items = buildDocumentMenuItems(doc, actions({ canWrite: true }));
		for (const item of items) {
			if (item.type === 'item') {
				expect(item.testid).toMatch(/^menu-doc-/);
			}
		}
	});

	it('omits the send-to item unless onSendTo is provided', () => {
		const items = buildDocumentMenuItems(doc, actions({ canWrite: true }));
		expect(items.some((i) => i.id === 'send-to')).toBe(false);
	});

	it('adds send-to (independent of canWrite) and forwards id + title', () => {
		const onSendTo = vi.fn();
		// canWrite=false: read-level action must still appear when the handler is set.
		const items = buildDocumentMenuItems(doc, actions({ canWrite: false, onSendTo }));
		const item = items.find((i) => i.id === 'send-to');
		if (item?.type !== 'item') throw new Error('unreachable');
		expect(item.icon).toBe('link');
		expect(item.testid).toBe('menu-doc-send-to');
		item.onSelect();
		expect(onSendTo).toHaveBeenCalledWith('doc-1', 'Hello');
	});
});

describe('buildDocumentMenuItems — new sub-document (UX-A)', () => {
	it('puts "new sub-document" first when canWrite and handler provided', () => {
		const onAddSubdoc = vi.fn();
		const items = buildDocumentMenuItems(doc, actions({ canWrite: true, onAddSubdoc }));
		expect(items[0]).toMatchObject({ id: 'new-subdoc', testid: 'menu-doc-new-subdoc' });
		expect(items[1]).toMatchObject({ type: 'separator' });
		(items[0] as { onSelect: () => void }).onSelect();
		expect(onAddSubdoc).toHaveBeenCalledWith(doc.id);
	});

	it('omits the item without canWrite even when the handler exists', () => {
		const items = buildDocumentMenuItems(
			doc,
			actions({ canWrite: false, onAddSubdoc: vi.fn() })
		);
		expect(items.some((i) => i.type === 'item' && i.id === 'new-subdoc')).toBe(false);
	});

	it('omits the item when no handler is provided', () => {
		const items = buildDocumentMenuItems(doc, actions({ canWrite: true }));
		expect(items.some((i) => i.type === 'item' && i.id === 'new-subdoc')).toBe(false);
	});

	it('should offer star and pin without write access and name the current state', () => {
		const onToggleStar = vi.fn();
		const onTogglePin = vi.fn();
		const unmarked = buildDocumentMenuItems(
			doc,
			actions({
				canWrite: false,
				marks: { starred: false, pinned: false, onToggleStar, onTogglePin },
			})
		);
		const marked = buildDocumentMenuItems(
			doc,
			actions({
				canWrite: false,
				marks: { starred: true, pinned: true, onToggleStar, onTogglePin },
			})
		);

		expect(unmarked.map((i) => i.id)).toEqual(['star', 'pin', 'sep-marks', 'open-new-tab']);
		for (const id of ['star', 'pin']) {
			const before = unmarked.find((i) => i.id === id);
			const after = marked.find((i) => i.id === id);
			if (before?.type !== 'item' || after?.type !== 'item') throw new Error('unreachable');
			expect(after.label).not.toBe(before.label);
			before.onSelect();
		}
		expect(onToggleStar).toHaveBeenCalledWith('doc-1');
		expect(onTogglePin).toHaveBeenCalledWith('doc-1');
	});

	it('should leave star and pin out when the caller passes no marks', () => {
		const items = buildDocumentMenuItems(doc, actions());
		expect(items.some((i) => i.id === 'star' || i.id === 'pin')).toBe(false);
	});
});
