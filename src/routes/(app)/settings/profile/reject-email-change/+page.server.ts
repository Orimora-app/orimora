import { auditClientAddress } from '#lib/server/api-helpers.ts';
import type { PageServerLoad } from './$types';
import { cancelEmailChangeByToken } from '#lib/server/services/email-change.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

export const load: PageServerLoad = async ({ url, locals, getClientAddress }) => {
	const token = url.searchParams.get('token');
	if (!token) return { rejected: false };

	// EC-1: "this wasn't me" — possession of the old-mailbox token is sufficient
	// to abort the pending change. Idempotent: a second click finds nothing to do.
	const result = await cancelEmailChangeByToken(locals.db, token);

	if (result.ok && locals.user?.teamId) {
		await auditBestEffort(locals.db, {
			teamId: locals.user.teamId,
			actorId: locals.user.id,
			action: 'account.email_change_cancelled',
			resourceType: 'user',
			resourceId: locals.user.id,
			ipAddress: auditClientAddress({ getClientAddress }),
		});
	}

	return { rejected: result.ok };
};
