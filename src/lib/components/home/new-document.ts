import { goto, invalidate } from '$app/navigation';
import { apiPostOrThrow } from '#lib/utils/api.ts';
import { toast } from '#lib/stores/toast.svelte.ts';
import * as m from '#lib/paraglide/messages.js';

/**
 * Creates an empty document in the given collection and opens it. Used by the
 * home page's first-run entry points, where the sidebar's own "new document"
 * affordance is easy to miss.
 */
export async function createDocumentAndOpen(collectionId: string): Promise<void> {
	try {
		const doc = await apiPostOrThrow<{ id: string }>('/api/documents.create', { collectionId });
		await invalidate('app:collections');
		await goto(`/doc/${doc.id}`);
	} catch (err) {
		toast.error(err instanceof Error ? err.message : m.cmd_toast_doc_create_failed());
	}
}
