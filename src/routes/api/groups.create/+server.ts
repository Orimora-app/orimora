import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { createGroup, createGroupSchema } from '#lib/server/services/groups.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'group.manage')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = createGroupSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const group = await createGroup(event.locals.db, user.teamId, user.id, {
		name: parsed.data.name,
		description: parsed.data.description,
		color: parsed.data.color,
	});

	// F-06-001: audit trail for group creation. Groups carry capabilities —
	// creating a group is the first step in any privilege-grant flow.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'group.create',
		resourceType: 'group',
		resourceId: group.id,
		metadata: { name: group.name },
		ipAddress: auditClientAddress(event),
	});

	return ok(group, 201);
};
