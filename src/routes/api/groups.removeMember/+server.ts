import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { findGroup, removeGroupMember } from '#lib/server/services/groups.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { z } from 'zod';

const schema = z.object({
	groupId: z.string().uuid(),
	userId: z.string().uuid(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'member.manage_groups')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const group = await findGroup(event.locals.db, parsed.data.groupId, user.teamId);
	if (!group) return fail('Group not found', 404);

	const result = await removeGroupMember(
		event.locals.db,
		parsed.data.groupId,
		parsed.data.userId,
		user.teamId
	);
	if (!result.success) {
		if (result.reason === 'last_admin') return fail('Cannot remove the last admin', 409);
		if (result.reason === 'owner_protected')
			return fail('The team owner cannot be removed from an admin group.', 409);
		return fail('Member not found', 404);
	}

	// F-06-001: audit trail — removing a member revokes group capabilities.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'group.remove_member',
		resourceType: 'group',
		resourceId: parsed.data.groupId,
		metadata: { targetUserId: parsed.data.userId },
		ipAddress: auditClientAddress(event),
	});

	return ok({ success: true });
};
