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
