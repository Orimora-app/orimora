/**
 * GET  /api/v1/tags   – list tags visible to the caller (name, color, documentCount)
 * POST /api/v1/tags    – create a tag (name + optional color, create-or-reuse)
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { json } from '@sveltejs/kit';
import {
	requireUser,
	requireApiOrCapability,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { listVisibleTags, createTag } from '$lib/server/services/tags';
import { hasScope } from '$lib/server/services/api-keys';

const restError = (message: string, status = 400) => json({ error: message }, { status });

export const GET: RequestHandler = async (event) => {
	requireUser(event);
	const apiKey = event.locals.apiKey;
	if (apiKey && !hasScope(apiKey, 'read')) return restError('API key lacks read scope', 403);

	// Visibility (incl. restricted-tag ACL) is enforced inside listVisibleTags
	// against the API-key owner's capabilities — restricted tags the caller
	// cannot see are not leaked.
	const tags = await listVisibleTags(event.locals.db, toServiceActor(event));
	return json({
		data: tags.map((t) => ({
			id: t.id,
			name: t.name,
			color: t.color,
			documentCount: Number(t.documentCount ?? 0),
		})),
	});
};

const CreateSchema = z.object({
	name: z.string().min(1).max(100),
	/** Optional UI color `#rrggbb`. */
	color: z
		.string()
		.max(32)
		.nullish()
		.transform((v) => v ?? null),
});

export const POST: RequestHandler = async (event) => {
	// Enforces API-key write scope and, for cookie sessions, the tag.create
	// capability. createTag re-checks tag.create as the binding gate.
	requireApiOrCapability(event, { capability: 'tag.create', scope: 'write' });

	const body = await event.request.json().catch(() => ({}));
	const parsed = CreateSchema.safeParse(body);
	if (!parsed.success) return restError(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		// create-or-reuse: returns the existing tag when the (normalized) name exists.
		const tag = await createTag(
			event.locals.db,
			toServiceActor(event),
			parsed.data.name,
			parsed.data.color
		);
		return json({ data: { id: tag.id, name: tag.name, color: tag.color } }, { status: 201 });
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return restError(denied.message, denied.status);
		throw err;
	}
};
