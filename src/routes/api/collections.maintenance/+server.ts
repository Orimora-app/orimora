/**
 * POST /api/collections.maintenance { collectionId, exempt } — take a
 * collection out of the maintenance rating ("no maintenance") or put it back.
 * The exemption is a rule for the rating, not a property like the name, so it
 * takes the `settings.maintenance` capability and read access to this
 * collection: whoever sets the rules must be able to see the collection.
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
	logAuditFromEvent,
} from '#lib/server/api-helpers.ts';
import { assertResourceAccess } from '#lib/server/services/access-control.ts';
import { setCollectionMaintenanceExempt } from '#lib/server/services/collections.ts';

const Schema = z.object({
	collectionId: z.string().uuid(),
	exempt: z.boolean(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireCapabilityUser(event);
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	const { collectionId, exempt } = parsed.data;

	try {
		await assertResourceAccess(
			event.locals.db,
			toServiceActor(event),
			{ kind: 'collection', id: collectionId },
			'read',
			{ capability: 'settings.maintenance' }
		);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}

	const change = await setCollectionMaintenanceExempt(
		event.locals.db,
		collectionId,
		user.teamId,
		exempt
	);
	if (!change) return fail('Collection not found', 404);

	if (change.previousExempt !== change.exempt) {
		await logAuditFromEvent(event, {
			action: 'collection.maintenance.change',
			resourceType: 'collection',
			resourceId: collectionId,
			metadata: { previousExempt: change.previousExempt, exempt: change.exempt },
		});
	}
	return ok({ exempt: change.exempt });
};
