/**
 * GET    /api/v1/documents/:id  – get document
 * PATCH  /api/v1/documents/:id  – update title / content
 * DELETE /api/v1/documents/:id  – soft-delete (trash)
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { json } from '@sveltejs/kit';
import {
	requireUser,
	requireApiOrCapability,
	toServiceActor,
	mapAppError,
} from '$lib/server/api-helpers';
import {
	findDocument,
	deleteDocument,
	renameDocument,
	saveDocumentContent,
	updateDocument,
} from '$lib/server/services/documents';
import { canReadDocument, assertResourceAccess } from '$lib/server/services/access-control';
import { setDocumentTagsByName, listTagNamesByDocument } from '$lib/server/services/tags';
import { documentTextSchema, documentContentUnknownSchema } from '$lib/server/schemas/documents';
import { buildDocumentModel } from '$lib/server/services/webhooks';
import { bus } from '$lib/server/event-bus';
import {
	dispatchDocumentUpdatedNotifications,
	dispatchDocumentPublishedNotifications,
} from '$lib/server/services/notify';
import { markdownToTiptapJson } from '$lib/utils/markdown';
import {
	hasCollabState,
	DOCUMENT_IS_COLLABORATIVE,
	DOCUMENT_IS_COLLABORATIVE_MESSAGE,
} from '$lib/server/collaboration/collab-state';
import { hasScope } from '$lib/server/services/api-keys';
import {
	loadAccessMap,
	resolveDocumentAccess,
	canRead,
	canWrite,
} from '$lib/server/services/api-key-access';

const UpdateSchema = z.object({
	title: z.string().max(255).optional(),
	content: documentContentUnknownSchema.optional(),
	text: documentTextSchema.optional(),
	published: z.boolean().optional(),
	/** Flat tag names to set on the document (create-or-reuse, unrestricted only). */
	tags: z.array(z.string()).max(100).optional(),
});

const restError = (message: string, status = 400) => json({ error: message }, { status });

export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;
	if (apiKey && !hasScope(apiKey, 'read')) return restError('API key lacks read scope', 403);

	const doc = await findDocument(event.locals.db, event.params.id!, user.teamId);
	if (!doc || doc.deletedAt) return restError('Document not found', 404);

	// Folder-share T1: a published_only key may never fetch a draft by id —
	// indistinguishable from "not found", so no draft existence leaks either.
	if (apiKey?.publishedOnly && !doc.publishedAt) {
		return restError('Document not found', 404);
	}

	if (apiKey) {
		const accessMap = await loadAccessMap(event.locals.db, apiKey);
		if (!canRead(resolveDocumentAccess(accessMap, doc.id, doc.collectionId))) {
			return restError('Document not found', 404);
		}
	} else {
		// H-1: cookie-session callers go through the restricted-collection read
		// model (API-key callers are bounded by their access-map above).
		const readable = await canReadDocument(
			event.locals.db,
			{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
			doc
		);
		if (!readable) return restError('Document not found', 404);
	}

	const tagList =
		(await listTagNamesByDocument(event.locals.db, user.teamId, [doc.id])).get(doc.id) ?? [];
	return json({ data: { ...doc, tags: tagList } });
};

export const PATCH: RequestHandler = async (event) => {
	// ADR 0003 § 7 — per-resource permission enforcement happens inside each
	// migrated service function via `assertResourceAccess` (capability + ACL +
	// owner-bypass in one call). Title updates (`renameDocument`) are migrated.
	// Content/published updates still rely on legacy `(db, id, teamId, …)`
	// signatures and will be migrated in the bulk wave; until then their
	// authorization rests on the cookie session (no per-resource check) and
	// `findDocument(... teamId)` for team isolation. Public-API exposure for
	// these legacy paths is gated by the API-Key scope check below.
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;
	if (apiKey && !hasScope(apiKey, 'write')) return restError('API key lacks write scope', 403);

	const body = await event.request.json().catch(() => ({}));
	const parsed = UpdateSchema.safeParse(body);
	if (!parsed.success) return restError(parsed.error.issues[0]?.message ?? 'Validation error');

	const { title, content, text, published, tags: tagNames } = parsed.data;
	const id = event.params.id!;
	const db = event.locals.db;

	const existing = await findDocument(db, id, user.teamId);
	if (!existing || existing.deletedAt) return restError('Document not found', 404);

	if (apiKey) {
		const accessMap = await loadAccessMap(db, apiKey);
		if (!canWrite(resolveDocumentAccess(accessMap, id, existing.collectionId))) {
			return restError('API key cannot write to this document', 403);
		}
	}
	const hadPublished = existing.publishedAt != null;

	// Stage 0 guard (audit/2026-06-27-mcp-collab-write-yjs-design.md): refuse body
	// writes to a collaboratively edited document — they would only touch
	// documents.content and be silently overwritten by the Yjs mirror.
	// Title/published/tags-only edits are not body writes and stay allowed.
	if ((content !== undefined || text !== undefined) && (await hasCollabState(db, id))) {
		return json(
			{ error: DOCUMENT_IS_COLLABORATIVE, message: DOCUMENT_IS_COLLABORATIVE_MESSAGE },
			{ status: 409 }
		);
	}

	let bodyUpdated = false;
	if (content !== undefined) {
		try {
			const updated = await saveDocumentContent(
				db,
				toServiceActor(event),
				id,
				content as object,
				text ?? ''
			);
			if (!updated) return restError('Document not found', 404);
			// N-3: only count a real content change toward the fan-out/webhook.
			bodyUpdated = updated.contentChanged;
			// A3-H-20: backlink maintenance moved into saveDocumentContent.
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return restError(denied.message, denied.status);
			throw err;
		}
	} else if (text !== undefined) {
		const pm = markdownToTiptapJson(text) as object;
		try {
			const updated = await saveDocumentContent(db, toServiceActor(event), id, pm, text);
			if (!updated) return restError('Document not found', 404);
			// N-3: only count a real content change toward the fan-out/webhook.
			bodyUpdated = updated.contentChanged;
			// A3-H-20: backlink maintenance moved into saveDocumentContent.
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return restError(denied.message, denied.status);
			throw err;
		}
	}
	if (title !== undefined) {
		try {
			const updated = await renameDocument(db, toServiceActor(event), id, title);
			if (!updated) return restError('Document not found', 404);
			bodyUpdated = true;
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return restError(denied.message, denied.status);
			throw err;
		}
	}
	if (published !== undefined) {
		try {
			const updated = await updateDocument(db, toServiceActor(event), id, {
				publishedAt: published ? new Date() : null,
				lastModifiedById: user.id,
			});
			if (!updated) return restError('Document not found', 404);
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return restError(denied.message, denied.status);
			throw err;
		}
	}

	// Flat tags (create-or-reuse, unrestricted only). Write access for API keys
	// was gated via canWrite above; for cookie sessions a tags-only edit has no
	// sub-operation ACL, so enforce write access here.
	let appliedTags: string[] | undefined;
	if (tagNames !== undefined) {
		if (!apiKey) {
			try {
				await assertResourceAccess(
					db,
					toServiceActor(event),
					{ kind: 'document', id },
					'write',
					{
						capability: 'document.create',
					}
				);
			} catch (err) {
				const denied = mapAppError(err, event);
				if (denied) return restError(denied.message, denied.status);
				throw err;
			}
		}
		appliedTags = (await setDocumentTagsByName(db, user.teamId, id, tagNames)).tags;
	}

	const fresh = await findDocument(db, id, user.teamId);
	if (!fresh) return restError('Document not found', 404);

	const actorLabel = user.name?.trim() || user.email;
	const docTitle = fresh.title ?? 'Untitled';

	if (bodyUpdated) {
		bus.emit({
			type: 'document.updated',
			db,
			teamId: user.teamId,
			actorId: user.id,
			modelId: id,
			model: buildDocumentModel(fresh),
		});
		dispatchDocumentUpdatedNotifications(db, {
			teamId: user.teamId,
			actorId: user.id,
			actorLabel,
			documentId: id,
			documentTitle: docTitle,
		});
	}

	if (published !== undefined) {
		const nowPublished = fresh.publishedAt != null;
		if (nowPublished && !hadPublished) {
			bus.emit({
				type: 'document.published',
				db,
				teamId: user.teamId,
				actorId: user.id,
				modelId: id,
				model: buildDocumentModel(fresh),
			});
			dispatchDocumentPublishedNotifications(db, {
				teamId: user.teamId,
				actorId: user.id,
				actorLabel,
				documentId: id,
				documentTitle: docTitle,
			});
		} else if (!nowPublished && hadPublished) {
			bus.emit({
				type: 'document.updated',
				db,
				teamId: user.teamId,
				actorId: user.id,
				modelId: id,
				model: buildDocumentModel(fresh),
			});
		}
	}

	const tagList =
		appliedTags ?? (await listTagNamesByDocument(db, user.teamId, [id])).get(id) ?? [];
	return json({ data: { ...fresh, tags: tagList } });
};

export const DELETE: RequestHandler = async (event) => {
	// F-04-002: cookie viewers were previously unchecked here, letting them
	// delete any document via /api/v1 even when the internal RPC layer would
	// require document.delete_any. Note: this gate only covers the bypass via
	// v1; the wider Service-Layer permission refactor (Strang 1) will add the
	// per-resource owner check that is the second leg of the contract.
	const { user, apiKey } = requireApiOrCapability(event, {
		capability: 'document.delete_any',
		scope: 'write',
	});

	if (apiKey) {
		const existing = await findDocument(event.locals.db, event.params.id!, user.teamId);
		if (!existing || existing.deletedAt) return restError('Document not found', 404);
		const accessMap = await loadAccessMap(event.locals.db, apiKey);
		if (!canWrite(resolveDocumentAccess(accessMap, existing.id, existing.collectionId))) {
			return restError('API key cannot delete this document', 403);
		}
	}

	const docSnapshot = await findDocument(event.locals.db, event.params.id!, user.teamId);
	let deleted;
	try {
		deleted = await deleteDocument(event.locals.db, toServiceActor(event), event.params.id!);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return restError(denied.message, denied.status);
		throw err;
	}
	if (!deleted) return restError('Document not found', 404);
	if (docSnapshot) {
		bus.emit({
			type: 'document.deleted',
			db: event.locals.db,
			teamId: user.teamId,
			actorId: user.id,
			modelId: docSnapshot.id,
			model: buildDocumentModel(docSnapshot),
		});
	}
	return json({ id: event.params.id });
};
