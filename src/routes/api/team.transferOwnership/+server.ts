import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, parseBody, ok, fail, auditClientAddress } from '#lib/server/api-helpers.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import { transferTeamOwnership } from '#lib/server/services/team-ownership.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { z } from 'zod';

const schema = z.object({ newOwnerUserId: z.string().uuid() });

/**
 * OWN: transfer team ownership. Only the current owner may call this (enforced
 * in the service); changing the protected principal is privilege-critical, so
 * step-up is required and the transfer is audited.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	if (!user.teamId) return fail('No team', 400);
	await requireStepUp(event);

	const parsed = schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const result = await transferTeamOwnership(event.locals.db, {
		actorId: user.id,
		teamId: user.teamId,
		newOwnerUserId: parsed.data.newOwnerUserId,
	});
	if ('error' in result) return fail(result.error, 409);

	await auditBestEffort(event.locals.db, {
		teamId: result.teamId,
		actorId: user.id,
		action: 'team.ownership_transferred',
		resourceType: 'team',
		resourceId: result.teamId,
		metadata: { previousOwnerId: result.previousOwnerId, newOwnerId: result.newOwnerId },
		ipAddress: auditClientAddress(event),
	});

	return ok({ newOwnerId: result.newOwnerId });
};
