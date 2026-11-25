import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { getAuditExportStatus } from '#lib/server/services/audit-export.ts';

/** Audit SIEM export status for the admin page (E3.2). */
export const GET: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.audit')) return fail('Insufficient permissions', 403);
	return ok(await getAuditExportStatus(event.locals.db));
};
