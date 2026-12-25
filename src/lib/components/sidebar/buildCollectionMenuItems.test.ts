import { describe, expect, it, vi } from 'vitest';
import { buildCollectionMenuItems, type CollectionMenuActions } from './buildCollectionMenuItems';

const collection = { id: 'col-1', name: 'Engineering' };

function actions(overrides: Partial<CollectionMenuActions> = {}): CollectionMenuActions {
	return {
		canWrite: true,
		importLoading: false,
		onArchive: vi.fn(),
		onDelete: vi.fn(),
		onImport: vi.fn(),
		onExport: vi.fn(),
		...overrides,
	};
}

describe('buildCollectionMenuItems', () => {
	it('always includes export + import items, in stable order', () => {
		const items = buildCollectionMenuItems(collection, actions({ canWrite: false }));
		const ids = items.map((i) => i.id);
		expect(ids).toEqual(['export-zip-md', 'export-zip-html', 'import-zip']);
	});

	it('appends archive + delete + separator when canWrite=true', () => {
		const items = buildCollectionMenuItems(collection, actions({ canWrite: true }));
		const ids = items.map((i) => i.id);
		expect(ids).toEqual([
			'export-zip-md',
			'export-zip-html',
			'import-zip',
			'sep-write',
			'archive',
			'delete',
		]);
	});

	it('marks delete item as destructive', () => {
		const items = buildCollectionMenuItems(collection, actions({ canWrite: true }));
		const del = items.find((i) => i.id === 'delete');
		if (del?.type !== 'item') throw new Error('unreachable');
		expect(del.destructive).toBe(true);
	});

	it('disables the import item when importLoading=true', () => {
		const items = buildCollectionMenuItems(
			collection,
			actions({ canWrite: false, importLoading: true })
		);
		const imp = items.find((i) => i.id === 'import-zip');
		if (imp?.type !== 'item') throw new Error('unreachable');
		expect(imp.disabled).toBe(true);
	});

	it('keeps import item enabled when importLoading=false', () => {
		const items = buildCollectionMenuItems(
			collection,
			actions({ canWrite: false, importLoading: false })
		);
		const imp = items.find((i) => i.id === 'import-zip');
		if (imp?.type !== 'item') throw new Error('unreachable');
		expect(imp.disabled).toBe(false);
	});

	it('forwards collection identity to action callbacks', () => {
		const onArchive = vi.fn();
		const onDelete = vi.fn();
		const onImport = vi.fn();
		const onExport = vi.fn();
		const items = buildCollectionMenuItems(
			collection,
			actions({ canWrite: true, onArchive, onDelete, onImport, onExport })
		);
		for (const item of items) {
			if (item.type === 'item') item.onSelect();
		}
		expect(onExport).toHaveBeenNthCalledWith(1, 'col-1', 'zip');
		expect(onExport).toHaveBeenNthCalledWith(2, 'col-1', 'html');
		expect(onImport).toHaveBeenCalledWith('col-1');
		expect(onArchive).toHaveBeenCalledWith('col-1');
		expect(onDelete).toHaveBeenCalledWith('col-1', 'Engineering');
	});

	it('every item has a stable testid', () => {
		const items = buildCollectionMenuItems(collection, actions({ canWrite: true }));
		for (const item of items) {
			if (item.type === 'item') {
				expect(item.testid).toMatch(/^menu-collection-/);
			}
		}
	});

	it('separator only appears when canWrite=true', () => {
		const writeable = buildCollectionMenuItems(collection, actions({ canWrite: true }));
		const readonly = buildCollectionMenuItems(collection, actions({ canWrite: false }));
		expect(writeable.some((i) => i.type === 'separator')).toBe(true);
		expect(readonly.some((i) => i.type === 'separator')).toBe(false);
	});

	it('omits the rename item unless onRename is provided', () => {
		const items = buildCollectionMenuItems(collection, actions({ canWrite: true }));
		expect(items.some((i) => i.id === 'rename')).toBe(false);
	});

	it('adds the rename item (only with canWrite) and forwards id + current name', () => {
		const onRename = vi.fn();
		const items = buildCollectionMenuItems(collection, actions({ canWrite: true, onRename }));
		const rename = items.find((i) => i.id === 'rename');
		if (rename?.type !== 'item') throw new Error('unreachable');
		expect(rename.icon).toBe('edit');
		expect(rename.testid).toBe('menu-collection-rename');
		rename.onSelect();
		expect(onRename).toHaveBeenCalledWith('col-1', 'Engineering');

		// canWrite=false hides the whole write block, rename included.
		const readonly = buildCollectionMenuItems(
			collection,
			actions({ canWrite: false, onRename })
		);
		expect(readonly.some((i) => i.id === 'rename')).toBe(false);
	});

	it('omits the share-folder item unless onShareFolder is provided', () => {
		const items = buildCollectionMenuItems(collection, actions({ canWrite: true }));
		expect(items.some((i) => i.id === 'share-folder')).toBe(false);
	});

	it('adds the share-folder item (only with canWrite) and forwards id + name', () => {
		const onShareFolder = vi.fn();
		const items = buildCollectionMenuItems(
			collection,
			actions({ canWrite: true, onShareFolder })
		);
		const share = items.find((i) => i.id === 'share-folder');
		if (share?.type !== 'item') throw new Error('unreachable');
		expect(share.icon).toBe('link');
		expect(share.testid).toBe('menu-collection-share-folder');
		share.onSelect();
		expect(onShareFolder).toHaveBeenCalledWith('col-1', 'Engineering');

		// canWrite=false hides the whole write block, share included.
		const readonly = buildCollectionMenuItems(
			collection,
			actions({ canWrite: false, onShareFolder })
		);
		expect(readonly.some((i) => i.id === 'share-folder')).toBe(false);
	});
});

describe('buildCollectionMenuItems — new document (UX-A)', () => {
	it('puts "new document" first when canWrite and handler provided', () => {
		const onNewDocument = vi.fn();
		const items = buildCollectionMenuItems(
			collection,
			actions({ canWrite: true, onNewDocument })
		);
		expect(items[0]).toMatchObject({ id: 'new-document', testid: 'menu-collection-new-doc' });
		expect(items[1]).toMatchObject({ type: 'separator' });
		(items[0] as { onSelect: () => void }).onSelect();
		expect(onNewDocument).toHaveBeenCalledWith(collection.id);
	});

	it('omits the item without canWrite even when the handler exists', () => {
		const items = buildCollectionMenuItems(
			collection,
			actions({ canWrite: false, onNewDocument: vi.fn() })
		);
		expect(items.some((i) => i.type === 'item' && i.id === 'new-document')).toBe(false);
	});

	it('omits the item when no handler is provided', () => {
		const items = buildCollectionMenuItems(collection, actions({ canWrite: true }));
		expect(items.some((i) => i.type === 'item' && i.id === 'new-document')).toBe(false);
	});

	it('should offer to exclude a rated collection and to include an exempt one', () => {
		const onSetMaintenanceExempt = vi.fn();
		const rated = buildCollectionMenuItems(collection, actions({ onSetMaintenanceExempt }));
		const exclude = rated.find((i) => i.id === 'maintenance');
		if (exclude?.type !== 'item') throw new Error('unreachable');
		exclude.onSelect();
		expect(onSetMaintenanceExempt).toHaveBeenLastCalledWith('col-1', true);

		const exempt = buildCollectionMenuItems(
			{ ...collection, maintenanceExempt: true },
			actions({ onSetMaintenanceExempt })
		);
		const include = exempt.find((i) => i.id === 'maintenance');
		if (include?.type !== 'item') throw new Error('unreachable');
		expect(include.label).not.toBe(exclude.label);
		include.onSelect();
		expect(onSetMaintenanceExempt).toHaveBeenLastCalledWith('col-1', false);
	});

	it('should show the maintenance item by its handler alone, not by write access', () => {
		const noHandler = buildCollectionMenuItems(collection, actions({ canWrite: true }));
		expect(noHandler.some((i) => i.id === 'maintenance')).toBe(false);
		const readonly = buildCollectionMenuItems(
			collection,
			actions({ canWrite: false, onSetMaintenanceExempt: vi.fn() })
		);
		expect(readonly.at(-1)?.id).toBe('maintenance');

		const writeable = buildCollectionMenuItems(
			collection,
			actions({ canWrite: true, onSetMaintenanceExempt: vi.fn() })
		);
		const ids = writeable.map((i) => i.id);
		expect(ids.indexOf('maintenance')).toBeLessThan(ids.indexOf('archive'));
		expect(ids.at(-1)).toBe('delete');
	});
});
