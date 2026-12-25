import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { unsuspendUser } from '#lib/server/services/users.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { z } from 'zod';

const schema = z.object({ userId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'member.suspend')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const updated = await unsuspendUser(event.locals.db, parsed.data.userId, user.teamId);
	if (!updated) return fail('User not found', 404);

	// F-06-004: audit trail for user unsuspension.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'user.unsuspend',
		resourceType: 'user',
		resourceId: parsed.data.userId,
		ipAddress: auditClientAddress(event),
	});

	return ok(updated);
};
