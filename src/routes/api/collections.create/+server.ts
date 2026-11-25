import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
	logAuditFromEvent,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { CreateCollectionSchema } from '#lib/server/schemas/collections.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { setCollectionTags } from '#lib/server/services/tags.ts';
import { bus } from '#lib/server/event-bus.ts';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);

	// F-06-010: viewers must not be able to create collections.
	if (!can(capabilityUser, 'collection.create')) {
		return fail('Insufficient permissions', 403);
	}
	const body = await parseBody(event);
	const parsed = CreateCollectionSchema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	}

	const { tags, ...collectionData } = parsed.data;
	const collection = await createCollection(event.locals.db, {
		...collectionData,
		teamId: user.teamId,
		createdById: user.id,
	});

	if (tags && tags.length > 0) {
		try {
			await setCollectionTags(event.locals.db, toServiceActor(event), collection.id, tags);
		} catch (err) {
			const mapped = mapAppError(err, event);
			if (mapped) return fail(mapped.message, mapped.status);
			throw err;
		}
	}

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

	await logAuditFromEvent(event, {
		action: 'collection.create',
		resourceType: 'collection',
		resourceId: collection.id,
		metadata: { name: collection.name },
	});

	return ok(collection, 201);
};
