import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { updateGroup, updateGroupSchema } from '#lib/server/services/groups.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'group.manage')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = updateGroupSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const group = await updateGroup(event.locals.db, parsed.data.id, user.teamId, {
		name: parsed.data.name,
		description: parsed.data.description,
		color: parsed.data.color,
	});
	if (!group) return fail('Group not found', 404);

	// F-06-001: audit trail — captures which fields were updated for forensic
	// queries (e.g. "show me all group renames in the last 30 days").
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'group.update',
		resourceType: 'group',
		resourceId: parsed.data.id,
		metadata: {
			updatedFields: [
				parsed.data.name !== undefined && 'name',
				parsed.data.description !== undefined && 'description',
				parsed.data.color !== undefined && 'color',
			].filter(Boolean),
		},
		ipAddress: auditClientAddress(event),
	});

	return ok(group);
};
