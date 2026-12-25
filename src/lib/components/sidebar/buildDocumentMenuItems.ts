import * as m from '#lib/paraglide/messages.js';
import type { MenuEntry } from './menu-types';

export interface DocumentMenuActions {
	canWrite: boolean;
	onDuplicate: (id: string) => void | Promise<void>;
	onArchive: (id: string) => void | Promise<void>;
	onTrash: (id: string, title: string | null) => void | Promise<void>;
	/**
	 * Converts the document into a reusable team template. The item only appears
	 * when this is provided (and canWrite), so menus that don't support it — and
	 * the existing unit tests — stay unaffected.
	 */
	onSaveAsTemplate?: (id: string) => void | Promise<void>;
	/**
	 * Opens the "Senden an" (send-to) picker for this document. Only appears when
	 * provided — the sidebar passes it only if the user holds `document.send`.
	 * Independent of `canWrite` (sending needs only read on the document).
	 */
	onSendTo?: (id: string, title: string | null) => void;
	/** Defaults to opening `/doc/{id}` in a new tab via window.open. */
	onOpenNewTab?: (id: string) => void;
	/**
	 * A11y keyboard alternatives for drag-to-reorder.
	 * Pass null to disable the menu item (e.g. already first/last in list).
	 */
	onMoveUp?: (() => void | Promise<void>) | null;
	onMoveDown?: (() => void | Promise<void>) | null;
	/**
	 * UX-A: creates a blank sub-document under this document. First item when
	 * provided and canWrite — makes sub-document creation keyboard-reachable
	 * (the hover + button was mouse-only).
	 */
	onAddSubdoc?: (id: string) => void | Promise<void>;
	/**
	 * Star and pin. In the tree these are buttons that only show on hover, which
	 * touch does not have; the menu makes them reachable there. Independent of
	 * `canWrite`: both are personal marks.
	 */
	marks?: DocumentMarks;
}

export interface DocumentMarks {
	starred: boolean;
	pinned: boolean;
	onToggleStar: (id: string) => void | Promise<void>;
	onTogglePin: (id: string) => void | Promise<void>;
}

export interface DocumentLike {
	id: string;
	title: string | null;
}

/**
 * Pure builder for sidebar document menus. Same items power the right-click
 * ContextMenu, the kebab DropdownMenu, and any future surface (e.g. command
 * palette). Filtering is applied here, not in the menu component.
 */
export function buildDocumentMenuItems(
	doc: DocumentLike,
	actions: DocumentMenuActions
): MenuEntry[] {
	const items: MenuEntry[] = [];

	if (actions.canWrite && actions.onAddSubdoc) {
		items.push(
			{
				type: 'item',
				id: 'new-subdoc',
				label: m.sidebar_menu_new_subdoc(),
				icon: 'new-doc',
				testid: 'menu-doc-new-subdoc',
				onSelect: () => actions.onAddSubdoc!(doc.id),
			},
			{ type: 'separator', id: 'sep-new' }
		);
	}

	const marks = actions.marks;
	if (marks) {
		items.push(
			{
				type: 'item',
				id: 'star',
				label: marks.starred ? m.sidebar_star_remove() : m.sidebar_star_add(),
				icon: 'star',
				testid: 'menu-doc-star',
				onSelect: () => marks.onToggleStar(doc.id),
			},
			{
				type: 'item',
				id: 'pin',
				label: marks.pinned ? m.sidebar_pin_remove() : m.sidebar_pin_add(),
				icon: 'pin',
				testid: 'menu-doc-pin',
				onSelect: () => marks.onTogglePin(doc.id),
			},
			{ type: 'separator', id: 'sep-marks' }
		);
	}

	if (actions.canWrite && (actions.onMoveUp !== undefined || actions.onMoveDown !== undefined)) {
		items.push(
			{
				type: 'item',
				id: 'move-up',
				label: m.dnd_move_up(),
				icon: 'move-up' as const,
				testid: 'menu-doc-move-up',
				disabled: !actions.onMoveUp,
				onSelect: () => actions.onMoveUp?.(),
			},
			{
				type: 'item',
				id: 'move-down',
				label: m.dnd_move_down(),
				icon: 'move-down' as const,
				testid: 'menu-doc-move-down',
				disabled: !actions.onMoveDown,
				onSelect: () => actions.onMoveDown?.(),
			},
			{ type: 'separator', id: 'sep-move' }
		);
	}

	if (actions.canWrite) {
		items.push(
			{
				type: 'item',
				id: 'duplicate',
				label: m.sidebar_duplicate(),
				icon: 'duplicate',
				testid: 'menu-doc-duplicate',
				onSelect: () => actions.onDuplicate(doc.id),
			},
			{
				type: 'item',
				id: 'archive',
				label: m.sidebar_archive_action(),
				icon: 'archive',
				testid: 'menu-doc-archive',
				onSelect: () => actions.onArchive(doc.id),
			}
		);

		if (actions.onSaveAsTemplate) {
			items.push({
				type: 'item',
				id: 'save-as-template',
				label: m.sidebar_save_as_template(),
				icon: 'save-template',
				testid: 'menu-doc-save-as-template',
				onSelect: () => actions.onSaveAsTemplate?.(doc.id),
			});
		}

		items.push(
			{
				type: 'item',
				id: 'trash',
				label: m.sidebar_move_to_trash(),
				icon: 'trash',
				destructive: true,
				testid: 'menu-doc-trash',
				onSelect: () => actions.onTrash(doc.id, doc.title),
			},
			{ type: 'separator', id: 'sep-write' }
		);
	}

	if (actions.onSendTo) {
		items.push({
			type: 'item',
			id: 'send-to',
			label: m.send_to_action(),
			icon: 'link',
			testid: 'menu-doc-send-to',
			onSelect: () => actions.onSendTo?.(doc.id, doc.title),
		});
	}

	items.push({
		type: 'item',
		id: 'open-new-tab',
		label: m.sidebar_open_new_tab(),
		icon: 'open-new-tab',
		testid: 'menu-doc-open-new-tab',
		onSelect: () => {
			if (actions.onOpenNewTab) {
				actions.onOpenNewTab(doc.id);
			} else {
				window.open(`/doc/${doc.id}`, '_blank', 'noopener,noreferrer');
			}
		},
	});

	return items;
}
