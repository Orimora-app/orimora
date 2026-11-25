import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail, logAuditFromEvent } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { isAuditExportEnabled, sendTestEvent } from '#lib/server/services/audit-export.ts';

/**
 * Send a synthetic event to the configured SIEM sinks so an admin can verify
 * connectivity (E3.2). Not persisted to the audit log.
 */
export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.audit')) return fail('Insufficient permissions', 403);
	if (!isAuditExportEnabled()) return fail('No audit export sink is configured.', 400);

	try {
		await sendTestEvent();
	} catch (err) {
		return fail(err instanceof Error ? err.message : 'Test delivery failed', 502);
	}

	await logAuditFromEvent(event, {
		action: 'settings.audit_export_test',
		resourceType: 'system',
	});
	return ok({ delivered: true });
};
