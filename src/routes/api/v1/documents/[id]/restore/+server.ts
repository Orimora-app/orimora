/**
 * POST /api/v1/documents/:id/restore – restore a soft-deleted (trashed) document.
 *
 * The inverse of DELETE. List the trash via `GET /api/v1/documents?deleted=true`.
 */
import type { RequestHandler } from '@sveltejs/kit';
import { json } from '@sveltejs/kit';
import { requireApiOrCapability, mapAppError } from '$lib/server/api-helpers';
import { restoreDocument } from '$lib/server/services/documents';
import { findDocument } from '$lib/server/services/document-queries';
import { buildDocumentModel } from '$lib/server/services/webhooks';
import { bus } from '$lib/server/event-bus';
import {
	loadAccessMap,
	resolveDocumentAccess,
	canWrite,
} from '$lib/server/services/api-key-access';

const restError = (message: string, status = 400) => json({ error: message }, { status });

export const POST: RequestHandler = async (event) => {
	// Restore is destructive-class (un-trash): same gate as DELETE
	// (write scope + document.delete_any capability). restoreDocument re-checks
	// the per-resource ACL + owner-bypass as the binding gate.
	const { user, apiKey, actor } = await requireApiOrCapability(event, {
		capability: 'document.delete_any',
		scope: 'write',
	});

	const id = event.params.id!;
	const db = event.locals.db;

	if (apiKey) {
		// findDocument returns trashed rows too, so the access-map check works on
		// the document's collection before we restore it.
		const existing = await findDocument(db, id, user.teamId);
		if (!existing) return restError('Document not found', 404);
		const accessMap = await loadAccessMap(db, apiKey);
		if (!canWrite(resolveDocumentAccess(accessMap, id, existing.collectionId))) {
			return restError('API key cannot restore this document', 403);
		}
	}

	let restored;
	try {
		restored = await restoreDocument(db, actor, id);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return restError(denied.message, denied.status);
		throw err;
	}
	if (!restored) return restError('Document not found or not in trash', 404);

	const fresh = await findDocument(db, id, user.teamId);
	if (fresh) {
		bus.emit({
			type: 'document.updated',
			db,
			teamId: user.teamId,
			actorId: user.id,
			modelId: id,
			model: buildDocumentModel(fresh),
		});
	}

	return json({ data: { id: restored.id, status: 'restored' } });
};
