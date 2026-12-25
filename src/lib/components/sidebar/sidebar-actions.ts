import { invalidate } from '$app/navigation';
import { goto } from '$app/navigation';
import { toast } from '#lib/stores/toast.svelte.ts';
import * as m from '#lib/paraglide/messages.js';

const HTTP_CONFLICT = 409;

async function postJson(url: string, body: Record<string, unknown>): Promise<Response> {
	return fetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
}

export async function archiveDocument(id: string): Promise<void> {
	try {
		const res = await postJson('/api/documents.archive', { id });
		if (!res.ok) throw new Error('Failed');
		toast.success(m.sidebar_toast_doc_archived());
		await invalidate('app:collections');
	} catch {
		toast.error(m.sidebar_toast_doc_archive_failed());
	}
}

/**
 * Soft-deletes a document with a confirmation dialog.
 *
 * When `descendantCount` > 0 the dialog warns the user that *all* sub-documents
 * will be trashed alongside the parent. The actual cascade happens server-side
 * (deleteDocument in `#lib/server/services/documents.ts`) — passing the count here
 * is purely for UX so the user can't be surprised.
 */
export async function trashDocument(
	id: string,
	title: string | null,
	descendantCount = 0
): Promise<void> {
	const titleLabel = title || m.sidebar_untitled();
	const message =
		descendantCount > 0
			? m.sidebar_confirm_trash_with_children({ title: titleLabel, count: descendantCount })
			: m.sidebar_confirm_trash({ title: titleLabel });
	if (!confirm(message)) return;
	try {
		const res = await postJson('/api/documents.delete', { id });
		if (!res.ok) throw new Error('Failed');
		const body = (await res.json().catch(() => ({}))) as {
			data?: { descendantCount?: number };
		};
		const cascadedCount = body?.data?.descendantCount ?? 0;
		toast.success(
			cascadedCount > 0
				? m.sidebar_toast_doc_trashed_with_children({ count: cascadedCount })
				: m.sidebar_toast_doc_trashed()
		);
		await invalidate('app:collections');
	} catch {
		toast.error(m.sidebar_toast_doc_trash_failed());
	}
}

export async function duplicateDocument(id: string): Promise<void> {
	try {
		const res = await postJson('/api/documents.duplicate', { id });
		if (!res.ok) throw new Error('Failed');
		const body = (await res.json()) as { data?: { id: string } };
		toast.success(m.sidebar_toast_doc_duplicated());
		await invalidate('app:collections');
		if (body.data?.id) void goto(`/doc/${body.data.id}`);
	} catch {
		toast.error(m.sidebar_toast_doc_duplicate_failed());
	}
}

/**
 * Renames a collection via `POST /api/collections.update`. The whole backend
 * chain (schema, service, per-collection write gate) already supports this — the
 * UI was the only missing link. Returns whether the rename succeeded so the
 * caller (rename modal) can keep the dialog open on failure.
 */
export async function renameCollection(id: string, name: string): Promise<boolean> {
	try {
		const res = await postJson('/api/collections.update', { id, name });
		if (!res.ok) throw new Error('Failed');
		toast.success(m.sidebar_toast_collection_renamed());
		await invalidate('app:collections');
		return true;
	} catch {
		toast.error(m.sidebar_toast_collection_rename_failed());
		return false;
	}
}

export async function setCollectionMaintenanceExempt(id: string, exempt: boolean): Promise<void> {
	try {
		const res = await postJson('/api/collections.maintenance', { collectionId: id, exempt });
		if (!res.ok) throw new Error('Failed');
		toast.success(
			exempt
				? m.sidebar_toast_collection_maintenance_excluded()
				: m.sidebar_toast_collection_maintenance_included()
		);
		await invalidate('app:collections');
	} catch {
		toast.error(m.sidebar_toast_collection_maintenance_failed());
	}
}

export async function archiveCollection(id: string): Promise<void> {
	try {
		const res = await postJson('/api/collections.archive', { id, archive: true });
		if (!res.ok) throw new Error('Failed');
		toast.success(m.sidebar_toast_collection_archived());
		await invalidate('app:collections');
	} catch {
		toast.error(m.sidebar_toast_collection_archive_failed());
	}
}

export async function deleteCollection(id: string, name: string): Promise<boolean> {
	if (!confirm(m.sidebar_confirm_delete_collection({ name }))) return false;
	try {
		const res = await postJson('/api/collections.delete', { id });
		if (res.status === HTTP_CONFLICT) {
			toast.error(m.sidebar_toast_collection_delete_restricted());
			return false;
		}
		if (!res.ok) throw new Error('Failed');
		toast.success(m.sidebar_toast_collection_deleted());
		await invalidate('app:collections');
		return true;
	} catch {
		toast.error(m.sidebar_toast_collection_delete_failed());
		return false;
	}
}

export async function importZipToCollection(
	collectionId: string,
	file: File
): Promise<{ success: boolean; error?: string }> {
	try {
		const fd = new FormData();
		fd.append('file', file);
		fd.append('collectionId', collectionId);
		const res = await fetch('/api/collections.import', { method: 'POST', body: fd });
		const json = (await res.json()) as {
			ok: boolean;
			data?: { imported: number; skipped: number; errors: string[] };
			error?: string;
		};
		if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
		const { imported, skipped, errors } = json.data ?? { imported: 0, skipped: 0, errors: [] };
		const skippedText = skipped > 0 ? `, ${skipped} skipped` : '';
		const msg = m.sidebar_import_result({ count: String(imported), skipped: skippedText });
		alert(msg + (errors.length > 0 ? `\nErrors:\n${errors.slice(0, 5).join('\n')}` : ''));
		await invalidate('app:collections');
		return { success: true };
	} catch (err) {
		const errorMsg = err instanceof Error ? err.message : m.sidebar_import_failed();
		alert(`${m.sidebar_import_failed()}: ${errorMsg}`);
		return { success: false, error: errorMsg };
	}
}

export async function reorderCollections(orderedIds: string[]): Promise<void> {
	try {
		const res = await postJson('/api/collections.reorder', {
			items: orderedIds.map((id, i) => ({ id, sortOrder: i })),
		});
		if (!res.ok) throw new Error('Failed');
	} catch {
		// Non-critical: order persists on next page load anyway
	}
}

export async function submitNewDocument(
	collectionId: string,
	parentDocumentId?: string | null,
	templateId?: string | null
): Promise<string | null> {
	try {
		const body: Record<string, unknown> = { collectionId, title: '' };
		if (parentDocumentId) body.parentDocumentId = parentDocumentId;
		if (templateId) body.templateId = templateId;
		const res = await postJson('/api/documents.create', body);
		if (!res.ok) throw new Error('Failed');
		const json = (await res.json()) as { data?: { id: string } };
		const newId = json.data?.id;
		if (!newId) throw new Error('No id');
		await invalidate('app:collections');
		return newId;
	} catch {
		toast.error(m.sidebar_toast_doc_create_failed());
		return null;
	}
}

/**
 * Converts an existing document into a reusable team template via
 * `documents.convertToTemplate`. The new template appears in the settings list
 * and the command palette / sidebar "new from template" menu.
 */
export async function saveDocumentAsTemplate(documentId: string): Promise<void> {
	try {
		const res = await postJson('/api/documents.convertToTemplate', { documentId });
		if (!res.ok) throw new Error('Failed');
		toast.success(m.sidebar_toast_saved_as_template());
		await invalidate('app:collections');
	} catch {
		toast.error(m.sidebar_toast_save_as_template_failed());
	}
}
