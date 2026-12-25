import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { findGroup } from '#lib/server/services/groups.ts';
import { setGroupCapabilities, AdminsGroupProtected } from '#lib/server/services/capabilities.ts';
import { CAPABILITIES } from '#lib/server/policies/capabilities.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { z } from 'zod';

const schema = z.object({
	groupId: z.string().uuid(),
	capabilities: z.array(z.string()),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'group.manage')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const group = await findGroup(event.locals.db, parsed.data.groupId, user.teamId);
	if (!group) return fail('Group not found', 404);

	// Admins system group capabilities cannot be modified via API
	if (group.isSystem && group.name.toLowerCase() === 'admins') {
		return fail('Cannot modify capabilities of the Admins system group', 403);
	}

	// Filter to only valid capabilities (prevent injection of arbitrary strings)
	const caps = parsed.data.capabilities.filter((c): c is Capability =>
		CAPABILITIES.includes(c as Capability)
	);

	try {
		await setGroupCapabilities(event.locals.db, parsed.data.groupId, caps);
	} catch (err) {
		if (err instanceof AdminsGroupProtected) {
			return fail('Cannot modify capabilities of the Admins system group', 403);
		}
		throw err;
	}

	// F-06-001: audit trail — capability assignment is THE privilege-escalation
	// surface for groups. Store the full capability list (small, bounded set)
	// so forensics can diff "what could group X do at time T".
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'group.set_capabilities',
		resourceType: 'group',
		resourceId: parsed.data.groupId,
		metadata: { capabilities: caps, capabilityCount: caps.length },
		ipAddress: auditClientAddress(event),
	});

	return ok({ success: true, capabilities: caps });
};
