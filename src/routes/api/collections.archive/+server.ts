import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { assertResourceAccess } from '#lib/server/services/access-control.ts';
import { z } from 'zod';
import { archiveCollection, unarchiveCollection } from '#lib/server/services/collections.ts';
import { bus } from '#lib/server/event-bus.ts';
import { dispatchCollectionArchivedNotifications } from '#lib/server/services/notify.ts';

const Schema = z.object({
	id: z.string().uuid(),
	archive: z.boolean(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireCapabilityUser(event);

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	}

	const { id, archive } = parsed.data;

	// H-3: archive/unarchive is a collection mutation — require per-collection
	// write access (owner / explicit ACL / system-admin), not just the team-wide
	// `collection.create` capability. Prevents archiving a restricted collection
	// the actor was excluded from.
	try {
		await assertResourceAccess(
			event.locals.db,
			toServiceActor(event),
			{ kind: 'collection', id },
			'write',
			{
				capability: 'collection.create',
			}
		);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}

	const fn = archive ? archiveCollection : unarchiveCollection;
	const result = await fn(event.locals.db, id, user.teamId);

	if (!result) {
		return fail('Collection not found', 404);
	}

	bus.emit({
		type: 'collection.updated',
		db: event.locals.db,
		teamId: user.teamId,
		actorId: user.id,
		modelId: id,
		model: {
			id,
			name: result.name,
			teamId: user.teamId,
			updatedById: user.id,
			archived: archive,
			updatedAt: new Date().toISOString(),
		},
	});

	dispatchCollectionArchivedNotifications(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		actorLabel: user.name?.trim() || user.email,
		collectionId: id,
		collectionName: result.name ?? 'Collection',
		archived: archive,
	});

	return ok(result);
};
