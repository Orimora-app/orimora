import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { suspendUser, LastAdminError } from '#lib/server/services/users.ts';
import { OwnerProtectedError } from '#lib/server/services/member-protection.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { z } from 'zod';

const schema = z.object({
	userId: z.string().uuid(),
	/** Optional admin note visible in the audit trail (not shown to the suspended user). */
	reason: z.string().max(500).optional().nullable(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'member.suspend')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	if (parsed.data.userId === user.id) return fail('Cannot suspend yourself');

	let updated;
	try {
		updated = await suspendUser(event.locals.db, parsed.data.userId, user.teamId, user.id);
	} catch (err) {
		// OWN-2: the protected owner cannot be suspended by anyone.
		if (err instanceof OwnerProtectedError) return fail(err.message, 422);
		// A3-M-10: refuse to suspend the last admin (tenant lockout) with a clear 422.
		if (err instanceof LastAdminError) return fail(err.message, 422);
		throw err;
	}
	if (!updated) return fail('User not found', 404);

	// F-06-004: audit trail for user suspension.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'user.suspend',
		resourceType: 'user',
		resourceId: parsed.data.userId,
		metadata: { reason: parsed.data.reason ?? null },
		ipAddress: auditClientAddress(event),
	});

	return ok(updated);
};
