/**
 * Shared types for sidebar menus (kebab dropdowns + right-click context menus).
 *
 * Both menu surfaces (DropdownMenu via kebab, ContextMenu via right-click)
 * consume the same MenuEntry[] produced by `buildDocumentMenuItems` /
 * `buildCollectionMenuItems`, ensuring a single source of truth for items,
 * permission filtering and labels.
 */

/** Stable identifier mapped to an SVG glyph by `MenuIcon.svelte`. */
export type IconName =
	| 'new-doc'
	| 'cut'
	| 'paste'
	| 'duplicate'
	| 'edit'
	| 'archive'
	| 'trash'
	| 'open-new-tab'
	| 'export-down'
	| 'import-up'
	| 'lock'
	| 'move-up'
	| 'move-down'
	| 'save-template'
	| 'broadcast'
	| 'link'
	| 'clock'
	| 'star'
	| 'pin';

export interface MenuItem {
	type: 'item';
	/** Stable id for keys, testing and analytics. Must be unique within a single menu instance. */
	id: string;
	label: string;
	icon?: IconName;
	/** Renders the item with destructive (red) styling. */
	destructive?: boolean;
	disabled?: boolean;
	/** `data-testid` placed on the rendered item element for E2E targeting. */
	testid?: string;
	/** Invoked when the user activates the item (click, Enter, Space). */
	onSelect: () => void | Promise<void>;
}

export interface MenuSeparator {
	type: 'separator';
	id: string;
}

export type MenuEntry = MenuItem | MenuSeparator;
