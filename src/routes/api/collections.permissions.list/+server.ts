import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { getCollectionPermissions } from '#lib/server/services/collection-permissions.ts';
import { findCollection } from '#lib/server/services/collections.ts';

const schema = z.object({ collectionId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'collection.manage_permissions'))
		return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const collection = await findCollection(event.locals.db, parsed.data.collectionId, user.teamId);
	if (!collection) return fail('Collection not found', 404);

	const permissions = await getCollectionPermissions(
		event.locals.db,
		parsed.data.collectionId,
		user.teamId
	);

	return ok({ permissions, isRestricted: collection.isRestricted });
};
