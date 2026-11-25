import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { MfaResetDeniedError, resetMemberMfa } from '#lib/server/services/mfa-recovery.ts';
import { hasStepUpFactor, requireStepUp } from '#lib/server/auth/step-up.ts';
import { renderMfaResetNotificationEmail } from '#lib/server/email/security-notices.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { config } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';

const schema = z.object({ userId: z.string().uuid() });

/**
 * Admin MFA reset (E2.5) — lockout recovery when a member lost their authenticator
 * AND their backup codes. Team-scoped + member-management gated; audited
 * (`mfa.admin_reset`). After reset the member can sign in with just the magic
 * link and re-enroll.
 *
 * The rules (own factor of the admin, protected owner, own team) live in
 * `resetMemberMfa`. A refusal carries `details.reason` so the members page can
 * explain it. The member is mailed: a reset nobody asked for must not go unnoticed.
 */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'member.suspend')) return fail('Insufficient permissions', 403);

	const parsed = schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	// E2.6: stripping another user's MFA requires a recent step-up. An admin
	// without any factor would pass the soft step-up gate, so that case is
	// refused before it (and again inside the service).
	if (!(await hasStepUpFactor(event.locals.db, user.id))) {
		return denied(new MfaResetDeniedError('actor_factor_required'));
	}
	await requireStepUp(event);

	let target;
	try {
		target = await resetMemberMfa(event.locals.db, {
			actorId: user.id,
			teamId: user.teamId,
			targetUserId: parsed.data.userId,
			ipAddress: event.getClientAddress(),
		});
	} catch (err) {
		if (err instanceof MfaResetDeniedError) return denied(err);
		throw err;
	}

	const { subject, html, text } = renderMfaResetNotificationEmail({
		userName: target.name,
		securityUrl: `${config.appUrl}/settings/security`,
		locale: target.locale,
	});
	try {
		await queueEmail(target.email, subject, html, text);
	} catch (err) {
		// The reset stands and is audited; the member still sees the notice in the app.
		logger.error('Failed to queue the MFA reset notification', {
			targetUserId: target.userId,
			error: err,
		});
	}

	return ok({ reset: true });
};

function denied(err: MfaResetDeniedError): Response {
	return fail(err.message, err.reason === 'not_found' ? 404 : 403, { reason: err.reason });
}
