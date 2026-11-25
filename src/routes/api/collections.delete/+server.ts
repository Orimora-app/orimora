import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	logAuditFromEvent,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { deleteCollection } from '#lib/server/services/collections.ts';
import { bus } from '#lib/server/event-bus.ts';

const DeleteCollectionSchema = z.object({
	id: z.string().uuid(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);

	// F-06-010: only users with collection.delete_any may delete a collection
	// (this cascades to all documents — a destructive, irreversible operation).
	if (!can(capabilityUser, 'collection.delete_any')) {
		return fail('Insufficient permissions', 403);
	}
	const body = await parseBody(event);
	const parsed = DeleteCollectionSchema.safeParse(body);

	if (!parsed.success) {
		return fail('Invalid collection ID');
	}

	const deleted = await deleteCollection(event.locals.db, parsed.data.id, user.teamId);

	if (!deleted) {
		return fail('Collection not found', 404);
	}

	bus.emit({
		type: 'collection.deleted',
		db: event.locals.db,
		teamId: user.teamId,
		actorId: user.id,
		modelId: deleted.id,
		model: {
			id: deleted.id,
			teamId: user.teamId,
			deletedById: user.id,
		},
	});

	await logAuditFromEvent(event, {
		action: 'collection.delete',
		resourceType: 'collection',
		resourceId: deleted.id,
		severity: 'warning',
	});

	return ok({ id: deleted.id });
};
