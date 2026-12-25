import * as m from '#lib/paraglide/messages.js';
import type { MenuEntry } from './menu-types';

export interface CollectionMenuActions {
	canWrite: boolean;
	importLoading: boolean;
	onArchive: (id: string) => void | Promise<void>;
	onDelete: (id: string, name: string) => void | Promise<void>;
	onImport: (id: string) => void;
	/** Opens the rename dialog seeded with the current name. Only shown when canWrite is true. */
	onRename?: (id: string, currentName: string) => void;
	/** Opens the collection access management modal. Only shown when canWrite is true. */
	onManageAccess?: (id: string) => void;
	/** Defaults to triggering a download anchor for `/api/collections.export`. */
	onExport?: (id: string, format: 'zip' | 'html') => void;
	/**
	 * Opens the folder-share manager (connect the folder to a static site / CMS
	 * via a read-only, published-only key). Only appears when provided — gated on
	 * the `collection.share` capability by the caller.
	 */
	onShareFolder?: (id: string, name: string) => void;
	/**
	 * UX-A: creates a blank document in this collection. First item when
	 * provided and canWrite; template picking stays with the sidebar + button.
	 */
	onNewDocument?: (id: string) => void | Promise<void>;
	/**
	 * Takes the collection out of the maintenance rating or puts it back; called
	 * with the value to set. Only appears when provided — gated on the
	 * `settings.maintenance` capability by the caller, independent of canWrite.
	 */
	onSetMaintenanceExempt?: (id: string, exempt: boolean) => void | Promise<void>;
}

export interface CollectionLike {
	id: string;
	name: string;
	/** True when the collection is marked "no maintenance". */
	maintenanceExempt?: boolean;
}

/**
 * Programmatically triggers a download by injecting and clicking a temporary
 * anchor – matches the previous inline `<a download>` behaviour while letting
 * the menu items live in pure JS.
 */
function defaultExport(id: string, format: 'zip' | 'html'): void {
	const a = document.createElement('a');
	a.href = `/api/collections.export?id=${id}&format=${format}`;
	a.rel = 'noopener noreferrer';
	a.download = '';
	document.body.appendChild(a);
	a.click();
	a.remove();
}

export function buildCollectionMenuItems(
	collection: CollectionLike,
	actions: CollectionMenuActions
): MenuEntry[] {
	const items: MenuEntry[] = [];
	const exportFn = actions.onExport ?? defaultExport;

	const exempt = collection.maintenanceExempt === true;
	const setExempt = actions.onSetMaintenanceExempt;
	const maintenanceItem: MenuEntry | null = setExempt
		? {
				type: 'item',
				id: 'maintenance',
				label: exempt
					? m.collection_maintenance_include()
					: m.collection_maintenance_exclude(),
				icon: 'clock',
				testid: 'menu-collection-maintenance',
				onSelect: () => setExempt(collection.id, !exempt),
			}
		: null;

	if (actions.canWrite && actions.onNewDocument) {
		items.push(
			{
				type: 'item',
				id: 'new-document',
				label: m.sidebar_menu_new_doc(),
				icon: 'new-doc',
				testid: 'menu-collection-new-doc',
				onSelect: () => actions.onNewDocument!(collection.id),
			},
			{ type: 'separator', id: 'sep-new' }
		);
	}

	items.push(
		{
			type: 'item',
			id: 'export-zip-md',
			label: m.sidebar_export_zip_md(),
			icon: 'export-down',
			testid: 'menu-collection-export-md',
			onSelect: () => exportFn(collection.id, 'zip'),
		},
		{
			type: 'item',
			id: 'export-zip-html',
			label: m.sidebar_export_zip_html(),
			icon: 'export-down',
			testid: 'menu-collection-export-html',
			onSelect: () => exportFn(collection.id, 'html'),
		},
		{
			type: 'item',
			id: 'import-zip',
			label: actions.importLoading ? m.sidebar_importing() : m.sidebar_import_zip(),
			icon: 'import-up',
			disabled: actions.importLoading,
			testid: 'menu-collection-import',
			onSelect: () => actions.onImport(collection.id),
		}
	);

	if (actions.canWrite) {
		items.push({ type: 'separator', id: 'sep-write' });

		if (actions.onRename) {
			items.push({
				type: 'item',
				id: 'rename',
				label: m.sidebar_rename(),
				icon: 'edit',
				testid: 'menu-collection-rename',
				onSelect: () => actions.onRename!(collection.id, collection.name),
			});
		}

		if (actions.onManageAccess) {
			items.push({
				type: 'item',
				id: 'manage-access',
				label: m.collection_access_menu_item(),
				icon: 'lock',
				testid: 'menu-collection-manage-access',
				onSelect: () => actions.onManageAccess!(collection.id),
			});
		}

		if (actions.onShareFolder) {
			items.push({
				type: 'item',
				id: 'share-folder',
				label: m.folder_share_menu_item(),
				icon: 'link',
				testid: 'menu-collection-share-folder',
				onSelect: () => actions.onShareFolder!(collection.id, collection.name),
			});
		}

		if (maintenanceItem) items.push(maintenanceItem);

		items.push(
			{
				type: 'item',
				id: 'archive',
				label: m.sidebar_archive_action(),
				icon: 'archive',
				testid: 'menu-collection-archive',
				onSelect: () => actions.onArchive(collection.id),
			},
			{
				type: 'item',
				id: 'delete',
				label: m.sidebar_delete(),
				icon: 'trash',
				destructive: true,
				testid: 'menu-collection-delete',
				onSelect: () => actions.onDelete(collection.id, collection.name),
			}
		);
	}

	if (maintenanceItem && !actions.canWrite) {
		items.push({ type: 'separator', id: 'sep-maintenance' }, maintenanceItem);
	}

	return items;
}
