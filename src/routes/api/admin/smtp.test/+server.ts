import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { verifySmtpConnection } from '#lib/server/email/index.ts';
import { isSmtpConfigured } from '#lib/server/config.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';

/**
 * EC-4: live SMTP connectivity test. Instance-level outbound action — gated on
 * system admin like the off-site backup test. Reports whether SMTP is even
 * configured and, if so, whether the server accepts a connection.
 */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.team_edit')) {
		return fail('Insufficient permissions', 403);
	}
	if (!(user.isSystemAdmin ?? false)) {
		return fail('Testing SMTP requires a system administrator', 403);
	}

	const rl = await checkRateLimit(`smtp-test:${user.id}`, { max: 10, window: 60 });
	if (!rl.allowed) return fail('Too many attempts. Please wait a moment.', 429);

	if (!isSmtpConfigured()) {
		return ok({ ok: false, configured: false, error: 'No SMTP server is configured.' });
	}

	const result = await verifySmtpConnection();
	return ok({ ok: result.ok, configured: true, error: result.ok ? null : result.error });
};
