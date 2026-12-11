/**
 * GET  /api/v1/documents        – list documents (filterable by collectionId, status, limit, offset)
 * POST /api/v1/documents        – create document
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';

import { requireUser, requireApiOrCapability, mapAppError } from '#lib/server/api-helpers.ts';
import { createDocument, togglePublish } from '#lib/server/services/documents.ts';
import {
	listDocuments,
	countDocuments,
	findDocument,
} from '#lib/server/services/document-queries.ts';
import { buildDocumentModel } from '#lib/server/services/webhooks.ts';
import { bus } from '#lib/server/event-bus.ts';
import { markdownToTiptapJson, tiptapJsonToMarkdown } from '#lib/utils/markdown.ts';
import { slugify } from '#lib/utils/slug.ts';
import { hasScope } from '#lib/server/services/api-keys.ts';
import { documentTextSchema, documentContentUnknownSchema } from '#lib/server/schemas/documents.ts';
import {
	loadAccessMap,
	resolveCollectionAccess,
	filterDocuments,
	canRead,
	canWrite,
} from '#lib/server/services/api-key-access.ts';
import { setDocumentTagsByName, listTagNamesByDocument } from '#lib/server/services/tags.ts';

const CreateSchema = z.object({
	title: z.string().max(255).optional(),
	collectionId: z.string().uuid(),
	parentDocumentId: z.string().uuid().optional(),
	text: documentTextSchema.optional(),
	content: documentContentUnknownSchema.optional(),
	publish: z.boolean().optional(),
	/** Flat tag names to set on the document (create-or-reuse, unrestricted only). */
	tags: z.array(z.string()).max(100).optional(),
});

const restError = (message: string, status = 400) => Response.json({ error: message }, { status });

export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;
	if (apiKey && !hasScope(apiKey, 'read')) {
		return restError('API key lacks read scope', 403);
	}

	const GetSchema = z.object({
		collectionId: z.string().uuid().optional(),
		parentDocumentId: z.string().uuid().optional(),
		/** Exact title match, case-insensitive — for targeted existence lookups. */
		title: z.string().max(255).optional(),
		status: z.enum(['published', 'draft']).optional(),
		/**
		 * Filter to documents carrying this tag (by name, case-insensitive).
		 * Repeat the param (`?tag=a&tag=b`) for a multi-tag AND filter — only
		 * documents carrying *all* listed tags match. Collected via `getAll`
		 * below; the schema entry keeps the single-value form documented.
		 */
		tag: z.string().max(100).optional(),
		/** `true` lists the trash (soft-deleted) instead of active documents. */
		deleted: z.enum(['true', 'false']).optional(),
		limit: z.coerce.number().int().min(1).max(1000).optional(),
		offset: z.coerce.number().int().min(0).default(0),
		updatedSince: z
			.string()
			.datetime({ offset: true })
			.optional()
			.or(z.string().datetime().optional()),
		format: z.enum(['markdown']).optional(),
	});

	const raw: Record<string, string> = {};
	for (const [k, v] of event.url.searchParams.entries()) {
		if (v !== '') raw[k] = v;
	}
	const parsed = GetSchema.safeParse(raw);
	if (!parsed.success) {
		return restError(
			parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
		);
	}
	const { collectionId, parentDocumentId, title, offset } = parsed.data;
	// Folder-share T1: a published_only key sees ONLY published documents — the
	// consumer-supplied status param is ignored (cannot be used to pull drafts).
	const publishStatus = apiKey?.publishedOnly ? 'published' : parsed.data.status;
	const wantDeleted = parsed.data.deleted === 'true';
	const limit = Math.min(parsed.data.limit ?? 25, 100);

	// Multi-tag AND filter: collect every repeated `?tag=` value (the `raw` map
	// above only keeps the last). Deduped, blanks dropped; each value is bounded
	// to the same 100-char limit the schema enforces for the single form.
	const tags = [
		...new Set(
			event.url.searchParams
				.getAll('tag')
				.map((t) => t.trim())
				.filter(Boolean)
		),
	];
	if (tags.some((t) => t.length > 100)) {
		return restError('tag: each value must be at most 100 characters');
	}

	const rawSince = parsed.data.updatedSince;
	const updatedSince = rawSince ? new Date(rawSince) : undefined;
	const hasValidSince = updatedSince && !isNaN(updatedSince.getTime());

	const db = event.locals.db;

	const accessMap = apiKey ? await loadAccessMap(db, apiKey) : null;

	if (accessMap && collectionId && !canRead(resolveCollectionAccess(accessMap, collectionId))) {
		return restError('API key cannot access this collection', 403);
	}

	// H-2, A3-H-14: every caller is filtered by the restricted-collection read
	// model of the user it acts as. A key acts as its owner; its access map
	// (`filterDocuments`) only narrows that further. Applying the map alone let a
	// member read restricted collections through a key they minted themselves.
	const access = {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
	};

	if (hasValidSince) {
		const includeMarkdown = parsed.data.format === 'markdown';
		let docs = await listDocuments(db, user.teamId, {
			collectionId,
			parentDocumentId,
			title,
			publishStatus,
			tags,
			deleted: wantDeleted,
			updatedSince,
			limit: Math.min(parsed.data.limit ?? 500, 1000),
			access,
		});

		if (accessMap) docs = filterDocuments(accessMap, docs);

		const tagsByDoc = await listTagNamesByDocument(
			db,
			user.teamId,
			docs.map((d) => d.id)
		);
		const data = docs.map((doc) => ({
			...doc,
			tags: tagsByDoc.get(doc.id) ?? [],
			...(includeMarkdown
				? { markdownText: doc.content ? tiptapJsonToMarkdown(doc.content as object) : '' }
				: {}),
		}));

		return Response.json({ data, updatedSince: updatedSince!.toISOString() });
	}

	const [total, docs] = await Promise.all([
		countDocuments(db, user.teamId, {
			collectionId,
			parentDocumentId,
			title,
			publishStatus,
			tags,
			deleted: wantDeleted,
			access,
		}),
		listDocuments(db, user.teamId, {
			collectionId,
			parentDocumentId,
			title,
			limit,
			offset,
			publishStatus,
			tags,
			deleted: wantDeleted,
			access,
		}),
	]);

	const filtered = accessMap ? filterDocuments(accessMap, docs) : docs;

	// Total semantics:
	//   - No accessMap (cookie session): full count.
	//   - Unrestricted API key (`restrictedMode=false`): full count — filterDocuments
	//     is a no-op so `filtered.length` would equal page size (wrong when paged).
	//   - Restricted API key: page-clipped count is the only cheap signal we have
	//     today. TODO(strang-1): replace with a count-query that joins access scopes
	//     for an exact restricted-total. Tracked as part of Strang 1 follow-up.
	const adjustedTotal = !accessMap || !accessMap.restrictedMode ? total : filtered.length;

	const tagsByDoc = await listTagNamesByDocument(
		db,
		user.teamId,
		filtered.map((d) => d.id)
	);
	// Markdown mode (?format=markdown) makes the list directly SSG-consumable for
	// folder-pull: each doc gets a serialized `markdownText` body plus a derived,
	// URL-safe `slug`. Additive — JSON callers (default) see the unchanged shape.
	const includeMarkdown = parsed.data.format === 'markdown';
	const withTags = filtered.map((d) => ({
		...d,
		tags: tagsByDoc.get(d.id) ?? [],
		...(includeMarkdown
			? {
					slug: slugify(d.title ?? ''),
					markdownText: d.content ? tiptapJsonToMarkdown(d.content as object) : '',
				}
			: {}),
	}));

	return Response.json({ data: withTags, total: adjustedTotal, limit, offset });
};

export const POST: RequestHandler = async (event) => {
	// F-04-002: cookie-session callers were previously unchecked here, letting
	// viewers create documents via /api/v1 even when the internal RPC layer
	// would block them on the document.create capability. requireApiOrCapability
	// enforces both the API-key scope (write) and, for cookie sessions, the
	// document.create capability before any work begins.
	const { user, apiKey, actor } = await requireApiOrCapability(event, {
		capability: 'document.create',
		scope: 'write',
	});

	const body = await event.request.json().catch(() => ({}));
	const parsed = CreateSchema.safeParse(body);
	if (!parsed.success) return restError(parsed.error.issues[0]?.message ?? 'Validation error');

	if (apiKey) {
		const accessMap = await loadAccessMap(event.locals.db, apiKey);
		if (!canWrite(resolveCollectionAccess(accessMap, parsed.data.collectionId))) {
			return restError('API key cannot write to this collection', 403);
		}
	}

	const { text, content, publish, tags: tagNames, ...rest } = parsed.data;
	let recordContent: Record<string, unknown> | null = null;
	let recordText: string | null = null;
	if (content !== undefined && content !== null && typeof content === 'object') {
		recordContent = content as Record<string, unknown>;
		recordText = text ?? '';
	} else if (text !== undefined && text !== '') {
		recordContent = markdownToTiptapJson(text) as Record<string, unknown>;
		recordText = text;
	}

	let doc;
	try {
		doc = await createDocument(event.locals.db, {
			...rest,
			content: recordContent ?? undefined,
			text: recordText ?? undefined,
			teamId: user.teamId,
			createdById: user.id,
		});
	} catch (err) {
		// The target collection is not writable for the caller (OC-6): 403/404, not 500.
		const denied = mapAppError(err, event);
		if (denied) return restError(denied.message, denied.status);
		throw err;
	}

	if (publish === true) {
		try {
			await togglePublish(event.locals.db, actor, doc.id);
		} catch (err) {
			const denied = mapAppError(err, event);
			if (denied) return restError(denied.message, denied.status);
			throw err;
		}
	}

	// Flat tags (create-or-reuse, unrestricted only). Write access was already
	// gated above (write scope + collection write for keys; document.create cap
	// for sessions).
	let appliedTags: string[] | undefined;
	if (tagNames !== undefined) {
		appliedTags = (await setDocumentTagsByName(event.locals.db, user.teamId, doc.id, tagNames))
			.tags;
	}

	const fresh = await findDocument(event.locals.db, doc.id, user.teamId);
	if (fresh) {
		bus.emit({
			type: 'document.created',
			db: event.locals.db,
			teamId: user.teamId,
			actorId: user.id,
			modelId: fresh.id,
			model: buildDocumentModel(fresh),
		});
		if (publish === true && fresh.publishedAt) {
			bus.emit({
				type: 'document.published',
				db: event.locals.db,
				teamId: user.teamId,
				actorId: user.id,
				modelId: fresh.id,
				model: buildDocumentModel(fresh),
			});
		}
	}

	const created = fresh ?? doc;
	const tagList =
		appliedTags ??
		(await listTagNamesByDocument(event.locals.db, user.teamId, [doc.id])).get(doc.id) ??
		[];
	return Response.json({ data: { ...created, tags: tagList } }, { status: 201 });
};
