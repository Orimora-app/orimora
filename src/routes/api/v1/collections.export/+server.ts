import { json } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, parseQuery, toServiceActor, mapAppError } from '$lib/server/api-helpers';
import {
	buildCollectionMarkdownZip,
	buildCollectionHtmlZip,
} from '$lib/server/services/collection-zip';
import { hasScope } from '$lib/server/services/api-keys';
import {
	loadAccessMap,
	resolveCollectionAccess,
	canRead,
} from '$lib/server/services/api-key-access';
import { checkRateLimit } from '$lib/server/rate-limit';
import { z } from 'zod';

const querySchema = z.object({
	id: z.string().uuid(),
	format: z.enum(['zip', 'html']).default('zip'),
});

// L-2: a full collection export zips + Markdown/HTML-converts every document in
// the collection — far more expensive than a typical v1 call. Give it a tight,
// per-caller bucket on top of the shared global limiter so a key cannot burn the
// whole API budget on heavy exports.
const EXPORT_RATE_LIMIT_MAX = 10;
const EXPORT_RATE_LIMIT_WINDOW_SEC = 60;

const restError = (message: string, status: number) => json({ error: message }, { status });

/**
 * Public-API v1 collection export (F-04-008 primary fix).
 *
 * Three-layer authorisation:
 *
 *   1. **API-key-scope check** (only if request is API-key-authenticated):
 *      key MUST hold the `read` scope. Mirrors GET `/api/v1/documents`.
 *      Closes the audit's "API-Keys ohne `read`-Scope-Check" sub-finding.
 *
 *   2. **API-key per-collection ACL** (only if API key is in restricted
 *      mode): `loadAccessMap` + `canRead` enforce the key-bound
 *      collection allowlist. Without this, a `read`-scoped key with
 *      `restrictedMode = true` could still pull every collection. Same
 *      pattern as the documents-list endpoint.
 *
 *   3. **Per-resource ACL** (Cookie-session AND API-key paths): the
 *      service layer's `assertResourceAccess('read')` enforces
 *      `collection_permissions` via group membership / direct grant.
 *      This is the central fix for the audit's main finding — Cookie
 *      viewers can no longer download Restricted Collections via this
 *      route.
 *
 * `mapAppError` collapses NOT_FOUND/NO_PERMISSION/NO_CAPABILITY
 * into deterministic 404/403 with structured logging (PII-free) — so
 * the route's response shape is uniform regardless of WHY access was
 * denied (no enumeration leak through differential error codes).
 */
export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;
	if (apiKey && !hasScope(apiKey, 'read')) {
		return restError('API key lacks read scope', 403);
	}

	const rlKey = apiKey ? `v1export:key:${apiKey.id}` : `v1export:${user.id}`;
	const rl = await checkRateLimit(rlKey, {
		max: EXPORT_RATE_LIMIT_MAX,
		window: EXPORT_RATE_LIMIT_WINDOW_SEC,
	});
	if (!rl.allowed) {
		return restError(
			`Export rate limit exceeded. Max ${EXPORT_RATE_LIMIT_MAX} exports per minute.`,
			429
		);
	}

	const { id, format } = parseQuery(event, querySchema);

	if (apiKey) {
		const accessMap = await loadAccessMap(event.locals.db, apiKey);
		if (!canRead(resolveCollectionAccess(accessMap, id))) {
			return restError('API key cannot access this collection', 403);
		}
	}

	const actor = toServiceActor(event);

	// M-1: a folder-share token (`kb_` with `publishedOnly`) must never see
	// drafts — every other v1 read surface enforces this; the ZIP export must
	// too, or a read-only share link leaks unpublished document content.
	const publishedOnly = apiKey?.publishedOnly ?? false;

	try {
		const { filename, body } =
			format === 'html'
				? await buildCollectionHtmlZip(event.locals.db, actor, id, { publishedOnly })
				: await buildCollectionMarkdownZip(event.locals.db, actor, id, { publishedOnly });

		return new Response(Buffer.from(body), {
			headers: {
				'Content-Type': 'application/zip',
				'Content-Disposition': `attachment; filename="${filename}"`,
			},
		});
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return restError(denied.message, denied.status);
		throw err;
	}
};
