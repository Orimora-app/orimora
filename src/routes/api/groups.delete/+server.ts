import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { deleteGroup } from '#lib/server/services/groups.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { z } from 'zod';

const schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'group.manage')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const deleted = await deleteGroup(event.locals.db, parsed.data.id, user.teamId);
	if (!deleted) return fail('Group not found', 404);

	// F-06-001: audit trail for group deletion. CASCADE drops all memberships
	// + capability rows — the audit log is the only post-hoc evidence of who
	// had which access before deletion.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'group.delete',
		resourceType: 'group',
		resourceId: parsed.data.id,
		ipAddress: auditClientAddress(event),
	});

	return ok({ success: true });
};
