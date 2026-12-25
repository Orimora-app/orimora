/**
 * GET    /api/v1/documents/:id  – get document
 * PATCH  /api/v1/documents/:id  – update title / content
 * DELETE /api/v1/documents/:id  – soft-delete (trash)
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';

import {
	requireUser,
	requireApiOrCapability,
	toServiceActor,
	mapAppError,
	logRestAudit,
} from '#lib/server/api-helpers.ts';
import { deleteDocument, renameDocument, updateDocument } from '#lib/server/services/documents.ts';
import { findDocument } from '#lib/server/services/document-queries.ts';
import { getDocumentHealth } from '#lib/server/services/document-maintenance.ts';
import {
	assertResourceAccess,
	serviceActorForApiKey,
} from '#lib/server/services/access-control.ts';
import { setDocumentTagsByName, listTagNamesByDocument } from '#lib/server/services/tags.ts';
import { documentTextSchema, documentContentUnknownSchema } from '#lib/server/schemas/documents.ts';
import { buildDocumentModel } from '#lib/server/services/webhooks.ts';
import { bus } from '#lib/server/event-bus.ts';
import {
	dispatchDocumentUpdatedNotifications,
	dispatchDocumentPublishedNotifications,
} from '#lib/server/services/notify.ts';
import { markdownToTiptapJson } from '#lib/utils/markdown.ts';
import { analyzeMarkdownFidelity } from '#lib/server/utils/markdown-fidelity.ts';
import {
	replaceDocumentBody,
	type DocJson,
} from '#lib/server/collaboration/document-body-service.ts';
import { hasScope } from '#lib/server/services/api-keys.ts';
import { documentUpdateActorFor } from '#lib/server/services/document-update-log.ts';
import { loadReach } from '#lib/server/services/api-key-reach.ts';

const UpdateSchema = z.object({
	title: z.string().max(255).optional(),
	content: documentContentUnknownSchema.optional(),
	text: documentTextSchema.optional(),
	published: z.boolean().optional(),
	/** Flat tag names to set on the document (create-or-reuse, unrestricted only). */
	tags: z.array(z.string()).max(100).optional(),
	/**
	 * Accept a lossy Markdown body replace (see the guard below). Only relevant
	 * together with `text`; `content` (ProseMirror JSON) is never lossy.
	 */
	force: z.boolean().optional(),
});

const restError = (message: string, status = 400) => Response.json({ error: message }, { status });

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

	// Within the key's grants and readable for the user it acts as (A3-H-14).
	const reach = await loadReach(event.locals.db, toServiceActor(event), apiKey ?? null);
	if (!(await reach.canReadDocument(doc))) {
		return restError('Document not found', 404);
	}

	const tagList =
		(await listTagNamesByDocument(event.locals.db, user.teamId, [doc.id])).get(doc.id) ?? [];
	// The maintenance state, so a client can tell content that was not confirmed
	// for a long time from content that was.
	const rated = await getDocumentHealth(event.locals.db, doc.id, user.teamId, new Date());
	return Response.json({
		data: {
			...doc,
			tags: tagList,
			verifiedAt: rated?.verifiedAt ?? null,
			health: rated?.health ?? null,
		},
	});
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

	const { title, content, text, published, tags: tagNames, force } = parsed.data;
	const id = event.params.id!;
	const db = event.locals.db;

	const existing = await findDocument(db, id, user.teamId);
	if (!existing || existing.deletedAt) return restError('Document not found', 404);

	// Not readable for the caller: indistinguishable from "not found", and
	// before anything below inspects the document (the Markdown guard reports
	// which node types it holds).
	// Model A (policies/CLAUDE.md L-4): the actor carries the caller's effective
	// capabilities — the API-key OWNER's (loaded on demand) or the cookie
	// session's — so the body/title/publish/tags services authorize identically.
	const actor = apiKey ? await serviceActorForApiKey(db, apiKey) : toServiceActor(event);
	const reach = await loadReach(db, actor, apiKey ?? null);
	if (!(await reach.canReadDocument(existing))) {
		return restError('Document not found', 404);
	}
	if (apiKey && !(await reach.canWriteDocument(existing))) {
		return restError('API key cannot write to this document', 403);
	}
	const hadPublished = existing.publishedAt != null;

	// Body writes go through the Body-Command Port (audit/2026-06-27-...): the
	// change is applied to the authoritative Yjs CRDT and the projection is
	// flushed synchronously, so collaboratively edited docs are no longer
	// silently overwritten. Title/published/tags-only edits are not body writes.
	let bodyUpdated = false;
	const bodyContent: DocJson | undefined =
		content !== undefined
			? (content as DocJson)
			: text !== undefined
				? (markdownToTiptapJson(text) as DocJson)
				: undefined;
	// MCP-A applied to v1: `text` is Markdown, and our Markdown dialect is
	// narrower than the editor schema — a full replace silently destroys
	// callouts, formulas, comment anchors, mentions and embeds, and can even
	// drop table cells. That is exactly what the Obsidian push does on every
	// sync. Refuse unless the caller explicitly accepts the loss. `content`
	// (ProseMirror JSON) carries the full structure and is never guarded.
	if (text !== undefined && content === undefined && force !== true) {
		const fidelity = analyzeMarkdownFidelity(existing.content);
		if (!fidelity.lossless) {
			return Response.json(
				{
					error: 'Markdown replace would destroy content this document holds',
					code: 'LOSSY_MARKDOWN_REPLACE',
					unsupportedInMarkdown: fidelity.missingTypes,
					textWouldBeLost: fidelity.textLoss,
					hint: 'Send `content` (ProseMirror JSON) to keep everything, or set `force: true` to accept the loss.',
				},
				{ status: 409 }
			);
		}
	}
	if (bodyContent !== undefined) {
		try {
			const result = await replaceDocumentBody(db, actor, id, bodyContent, {
				origin: 'rest',
				credential: documentUpdateActorFor(apiKey ?? null),
			});
			if (!result) return restError('Document not found', 404);
			// External writes are deliberate; treat every successful body write as a
			// change for the reader fan-out (the Port has no editor-style no-op gate).
			bodyUpdated = true;
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return restError(denied.message, denied.status);
			throw err;
		}
	}
	if (title !== undefined) {
		try {
			const updated = await renameDocument(db, actor, id, title);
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
			const updated = await updateDocument(db, actor, id, {
				publishedAt: published ? new Date() : null,
			});
			if (!updated) return restError('Document not found', 404);
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return restError(denied.message, denied.status);
			throw err;
		}
	}

	// Flat tags (create-or-reuse, unrestricted only). A tags edit is a write on
	// the document — enforce capability + per-resource ACL for BOTH cookie and
	// API-key callers (Model A; the accessMap check above additionally bounds a
	// restricted key's collection scope).
	let appliedTags: string[] | undefined;
	if (tagNames !== undefined) {
		try {
			await assertResourceAccess(db, actor, { kind: 'document', id }, 'write', {
				capability: 'document.create',
			});
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return restError(denied.message, denied.status);
			throw err;
		}
		appliedTags = (await setDocumentTagsByName(db, user.teamId, id, tagNames)).tags;
	}

	const fresh = await findDocument(db, id, user.teamId);
	if (!fresh) return restError('Document not found', 404);

	// Which parts the request changed; IDs and field names only (A3-M-21).
	const changed = [
		bodyContent !== undefined ? 'body' : null,
		title !== undefined ? 'title' : null,
		published !== undefined ? 'published' : null,
		tagNames !== undefined ? 'tags' : null,
	].filter((field) => field !== null);
	if (changed.length > 0) {
		await logRestAudit(event, {
			action: 'document.update',
			resourceType: 'document',
			resourceId: id,
			metadata: { changed },
		});
	}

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
	return Response.json({ data: { ...fresh, tags: tagList } });
};

export const DELETE: RequestHandler = async (event) => {
	// F-04-002: cookie viewers were previously unchecked here, letting them
	// delete any document via /api/v1 even when the internal RPC layer would
	// require document.delete_any. Note: this gate only covers the bypass via
	// v1; the wider Service-Layer permission refactor (Strang 1) will add the
	// per-resource owner check that is the second leg of the contract.
	const { user, apiKey, actor } = await requireApiOrCapability(event, {
		capability: 'document.delete_any',
		scope: 'write',
	});

	if (apiKey) {
		const existing = await findDocument(event.locals.db, event.params.id!, user.teamId);
		if (!existing || existing.deletedAt) return restError('Document not found', 404);
		const reach = await loadReach(event.locals.db, actor, apiKey);
		if (!(await reach.canWriteDocument(existing))) {
			return restError('API key cannot delete this document', 403);
		}
	}

	const docSnapshot = await findDocument(event.locals.db, event.params.id!, user.teamId);
	let deleted;
	try {
		deleted = await deleteDocument(event.locals.db, actor, event.params.id!);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return restError(denied.message, denied.status);
		throw err;
	}
	if (!deleted) return restError('Document not found', 404);
	await logRestAudit(event, {
		action: 'document.delete',
		resourceType: 'document',
		resourceId: deleted.id,
		metadata: { descendantCount: deleted.descendantCount },
		severity: 'warning',
	});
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
	return Response.json({ id: event.params.id });
};
