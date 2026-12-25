import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	removeTagPermission,
	removeTagPermissionSchema,
	toRemoveTagPermissionInput,
} from '#lib/server/services/tag-permissions.ts';
import { tags } from '#lib/server/db/schema/index.ts';
import { eq, and } from 'drizzle-orm';
import { auditBestEffort } from '#lib/server/services/audit.ts';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'tag.manage_permissions'))
		return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = removeTagPermissionSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	// Verify tag belongs to the team
	const [tag] = await event.locals.db
		.select({ id: tags.id })
		.from(tags)
		.where(and(eq(tags.id, parsed.data.tagId), eq(tags.teamId, user.teamId)))
		.limit(1);

	if (!tag) return fail('Tag not found', 404);

	const removed = await removeTagPermission(
		event.locals.db,
		toRemoveTagPermissionInput(parsed.data)
	);
	if (!removed) return fail('Permission entry not found', 404);

	// F-06-001: audit trail for tag-permission removal.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'tag.permission.remove',
		resourceType: 'tag',
		resourceId: parsed.data.tagId,
		metadata: {
			principalType: parsed.data.userId ? 'user' : 'group',
			principalId: parsed.data.userId ?? parsed.data.groupId,
		},
		ipAddress: auditClientAddress(event),
	});

	return ok({ success: true });
};
