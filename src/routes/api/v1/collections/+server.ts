/**
 * GET  /api/v1/collections   – list collections
 * POST /api/v1/collections   – create collection
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';

import { requireUser, requireApiOrCapability } from '#lib/server/api-helpers.ts';
import { listCollectionsVisibleTo, createCollection } from '#lib/server/services/collections.ts';
import { bus } from '#lib/server/event-bus.ts';
import { hasScope } from '#lib/server/services/api-keys.ts';
import { loadAccessMap, filterCollections } from '#lib/server/services/api-key-access.ts';

const CreateSchema = z.object({
	name: z.string().min(1).max(255),
	icon: z.string().optional(),
	color: z.string().optional(),
	description: z.string().optional(),
});

const restError = (message: string, status = 400) => Response.json({ error: message }, { status });

export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;
	if (apiKey && !hasScope(apiKey, 'read')) return restError('API key lacks read scope', 403);

	// What the caller's user may see; a key acts as its owner (A3-H-14).
	let collections = await listCollectionsVisibleTo(event.locals.db, {
		userId: user.id,
		teamId: user.teamId,
		isSystemAdmin: user.isSystemAdmin ?? false,
	});

	if (apiKey?.restrictedMode) {
		const accessMap = await loadAccessMap(event.locals.db, apiKey);
		collections = filterCollections(accessMap, collections);
	}

	return Response.json({ data: collections });
};

export const POST: RequestHandler = async (event) => {
	// F-04-002: cookie-session callers were previously unchecked, letting
	// viewers create collections via /api/v1 in spite of collection.create
	// being required by the internal RPC. requireApiOrCapability enforces
	// API-key write scope OR cookie collection.create capability.
	const { user } = await requireApiOrCapability(event, {
		capability: 'collection.create',
		scope: 'write',
	});

	const body = await event.request.json().catch(() => ({}));
	const parsed = CreateSchema.safeParse(body);
	if (!parsed.success) return restError(parsed.error.issues[0]?.message ?? 'Validation error');

	const collection = await createCollection(event.locals.db, {
		...parsed.data,
		teamId: user.teamId,
		createdById: user.id,
	});

	bus.emit({
		type: 'collection.created',
		db: event.locals.db,
		teamId: user.teamId,
		actorId: user.id,
		modelId: collection.id,
		model: {
			id: collection.id,
			name: collection.name,
			teamId: user.teamId,
			createdById: user.id,
			createdAt: collection.createdAt?.toISOString?.() ?? new Date().toISOString(),
		},
	});

	return Response.json({ data: collection }, { status: 201 });
};
