import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { eq, and } from 'drizzle-orm';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { upsertCollectionPermission } from '#lib/server/services/collection-permissions.ts';
import { findCollection } from '#lib/server/services/collections.ts';
import { users, groups } from '#lib/server/db/schema/index.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

const schema = z
	.object({
		collectionId: z.string().uuid(),
		permission: z.enum(['read_only', 'read_write', 'admin']),
		userId: z.string().uuid().optional(),
		groupId: z.string().uuid().optional(),
	})
	.refine((d) => !!d.userId !== !!d.groupId, {
		message: 'Exactly one of userId or groupId must be provided',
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

	// Validate the target user/group belongs to this team
	if (parsed.data.userId) {
		const [targetUser] = await event.locals.db
			.select({ id: users.id })
			.from(users)
			.where(and(eq(users.id, parsed.data.userId), eq(users.teamId, user.teamId)))
			.limit(1);
		if (!targetUser) return fail('User not found in this team', 404);
	}

	if (parsed.data.groupId) {
		const [targetGroup] = await event.locals.db
			.select({ id: groups.id })
			.from(groups)
			.where(and(eq(groups.id, parsed.data.groupId), eq(groups.teamId, user.teamId)))
			.limit(1);
		if (!targetGroup) return fail('Group not found in this team', 404);
	}

	await upsertCollectionPermission(event.locals.db, parsed.data.collectionId, user.teamId, {
		userId: parsed.data.userId,
		groupId: parsed.data.groupId,
		permission: parsed.data.permission,
	});

	// F-06-001: audit trail for permission grants/changes — privilege-escalation
	// surface. Metadata captures the principal type + ID so forensics can answer
	// "who got read_write on collection X, when, by whom".
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'collection.permission.upsert',
		resourceType: 'collection',
		resourceId: parsed.data.collectionId,
		metadata: {
			permission: parsed.data.permission,
			principalType: parsed.data.userId ? 'user' : 'group',
			principalId: parsed.data.userId ?? parsed.data.groupId,
		},
		ipAddress: auditClientAddress(event),
	});

	return ok({});
};
