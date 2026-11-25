import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { listGroupMembers, findGroup } from '#lib/server/services/groups.ts';
import { getGroupCapabilities } from '#lib/server/services/capabilities.ts';
import { z } from 'zod';

const schema = z.object({ groupId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'group.manage')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const group = await findGroup(event.locals.db, parsed.data.groupId, user.teamId);
	if (!group) return fail('Group not found', 404);

	const [members, capabilities] = await Promise.all([
		listGroupMembers(event.locals.db, parsed.data.groupId),
		getGroupCapabilities(event.locals.db, parsed.data.groupId),
	]);

	return ok({ members, capabilities, group });
};
