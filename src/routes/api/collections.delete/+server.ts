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
import {
	deleteCollection,
	RestrictedCollectionNotEmptyError,
} from '#lib/server/services/collections.ts';
import { bus } from '#lib/server/event-bus.ts';

const HTTP_CONFLICT = 409;

const DeleteCollectionSchema = z.object({
	id: z.string().uuid(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);

	// F-06-010: only users with collection.delete_any may delete a collection.
	// Its documents remain and lose their collection (AK-I-1).
	if (!can(capabilityUser, 'collection.delete_any')) {
		return fail('Insufficient permissions', 403);
	}
	const body = await parseBody(event);
	const parsed = DeleteCollectionSchema.safeParse(body);

	if (!parsed.success) {
		return fail('Invalid collection ID');
	}

	let deleted: Awaited<ReturnType<typeof deleteCollection>>;
	try {
		deleted = await deleteCollection(event.locals.db, parsed.data.id, user.teamId);
	} catch (err) {
		if (err instanceof RestrictedCollectionNotEmptyError) {
			return fail(err.message, HTTP_CONFLICT);
		}
		throw err;
	}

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
