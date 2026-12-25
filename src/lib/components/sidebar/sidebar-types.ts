/**
 * Shared types for sidebar document tree rendering.
 * Kept in a separate file because Svelte component files cannot export types
 * that other modules import via `{ type X }`.
 */

export interface DocumentItem {
	id: string;
	title: string | null;
	emoji: string | null;
	collectionId: string | null;
	parentDocumentId: string | null;
	publishedAt: Date | null | string;
	/** Non-nullable: all sidebar docs have a default sortOrder of 0. */
	sortOrder: number;
	children: DocumentItem[];
}

export interface CollectionTag {
	id: string;
	name: string;
	color?: string | null;
}

export interface CollectionItem {
	id: string;
	name: string;
	icon: string | null;
	color: string | null;
	isRestricted?: boolean;
	/** True when the collection is marked "no maintenance". */
	maintenanceExempt?: boolean;
	documents: DocumentItem[];
	tags?: CollectionTag[];
}

export interface TagItem {
	id: string;
	name: string;
	documentCount: number;
	color?: string | null;
	favorite: boolean;
}

export interface StarItem {
	id: string;
	documentId: string;
	title: string | null;
	emoji: string | null;
	createdAt: Date | string;
}

export interface PinItem {
	pinId: string;
	id: string;
	title: string;
	emoji: string | null;
}
