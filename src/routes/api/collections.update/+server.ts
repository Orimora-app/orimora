import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { assertResourceAccess } from '$lib/server/services/access-control';
import { UpdateCollectionSchema } from '$lib/server/schemas/collections';
import { updateCollection } from '$lib/server/services/collections';
import { setCollectionTags } from '$lib/server/services/tags';
import { bus } from '$lib/server/event-bus';
import { dispatchCollectionUpdatedNotifications } from '$lib/server/services/notify';

export const POST: RequestHandler = async (event) => {
	const { user } = requireCapabilityUser(event);

	const body = await parseBody(event);
	const parsed = UpdateCollectionSchema.safeParse(body);

	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	}

	const { id, tags, ...updates } = parsed.data;

	// H-3: gate on per-collection write access, not just the team-wide
	// `collection.create` capability. Mirrors the document-mutation model
	// (owner / explicit ACL / system-admin) so a member cannot rename, recolor
	// or retag a restricted collection they were excluded from. NOT_FOUND maps
	// to 404 (no cross-team / restricted-collection enumeration).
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
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}

	const updated = await updateCollection(event.locals.db, id, user.teamId, updates);

	if (!updated) {
		return fail('Collection not found', 404);
	}

	if (tags !== undefined) {
		try {
			await setCollectionTags(event.locals.db, toServiceActor(event), id, tags);
		} catch (err) {
			const denied = mapAccessDeniedError(err, event);
			if (denied) return fail(denied.message, denied.status);
			throw err;
		}
	}

	bus.emit({
		type: 'collection.updated',
		db: event.locals.db,
		teamId: user.teamId,
		actorId: user.id,
		modelId: id,
		model: {
			id,
			name: updated.name,
			teamId: user.teamId,
			updatedById: user.id,
			updatedAt: updated.updatedAt?.toISOString?.() ?? new Date().toISOString(),
		},
	});

	dispatchCollectionUpdatedNotifications(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		actorLabel: user.name?.trim() || user.email,
		collectionId: id,
		collectionName: updated.name,
	});

	return ok(updated);
};
