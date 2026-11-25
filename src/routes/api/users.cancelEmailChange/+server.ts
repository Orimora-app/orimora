import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, ok } from '#lib/server/api-helpers.ts';
import { cancelEmailChange } from '#lib/server/services/email-change.ts';
import { logAuditEvent } from '#lib/server/services/audit.ts';

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	await cancelEmailChange(event.locals.db, user.id);

	// F-06-001: audit trail. Symmetric with account.email_change_requested so
	// abandoned requests can be distinguished from cancelled requests.
	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'account.email_change_cancelled',
		resourceType: 'user',
		resourceId: user.id,
		ipAddress: event.getClientAddress(),
	}).catch(() => {});

	return ok({ cancelled: true });
};
