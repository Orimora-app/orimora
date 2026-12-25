import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { removeCollectionPermission } from '#lib/server/services/collection-permissions.ts';
import { findCollection } from '#lib/server/services/collections.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

const schema = z.object({
	permissionId: z.string().uuid(),
	collectionId: z.string().uuid(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'collection.manage_permissions'))
		return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const collection = await findCollection(event.locals.db, parsed.data.collectionId, user.teamId);
	if (!collection) return fail('Collection not found', 404);

	await removeCollectionPermission(
		event.locals.db,
		parsed.data.permissionId,
		parsed.data.collectionId,
		user.teamId
	);

	// F-06-001: audit trail for permission removal — privilege-revocation event,
	// equally important as upsert for forensic timelines.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'collection.permission.remove',
		resourceType: 'collection',
		resourceId: parsed.data.collectionId,
		metadata: { permissionId: parsed.data.permissionId },
		ipAddress: auditClientAddress(event),
	});

	return ok({});
};
