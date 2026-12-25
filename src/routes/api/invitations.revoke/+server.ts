import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { revokeInvitation } from '#lib/server/services/invitations.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);

	if (!can(capabilityUser, 'member.invite')) {
		return fail('Insufficient permissions', 403);
	}

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail('Invalid invitation ID');

	const revoked = await revokeInvitation(event.locals.db, parsed.data.id, user.teamId);
	if (!revoked) return fail('Invitation not found', 404);

	// F-06-001: audit trail for invitation revocation.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'invitation.revoke',
		resourceType: 'invitation',
		resourceId: parsed.data.id,
		ipAddress: auditClientAddress(event),
	});

	return ok({ id: parsed.data.id });
};
