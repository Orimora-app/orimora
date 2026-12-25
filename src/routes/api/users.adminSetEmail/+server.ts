import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, parseBody, ok, fail, auditClientAddress } from '#lib/server/api-helpers.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import { adminSetUserEmail } from '#lib/server/services/email-change.ts';
import { renderEmailChangedNotificationEmail } from '#lib/server/email/index.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { config } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { z } from 'zod';

const schema = z.object({
	userId: z.string().uuid(),
	email: z.string().email('Invalid email address').max(255),
});

/**
 * EC-3 recovery: a system admin sets another user's email directly, bypassing
 * dual-confirmation. The escape hatch for an inaccessible old mailbox. Gated on
 * system admin + step-up; the previous address is notified and the action is
 * audited (recovery: true) for forensics.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	if (!(user.isSystemAdmin ?? false)) return fail('Insufficient permissions', 403);
	if (!user.teamId) return fail('No team', 400);
	await requireStepUp(event);

	const parsed = schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const result = await adminSetUserEmail(event.locals.db, {
		actorIsSystemAdmin: true,
		actorTeamId: user.teamId,
		targetUserId: parsed.data.userId,
		newEmail: parsed.data.email,
	});
	if ('error' in result) return fail(result.error, 409);

	await auditBestEffort(event.locals.db, {
		teamId: result.teamId,
		actorId: user.id,
		action: 'account.email_changed',
		resourceType: 'user',
		resourceId: result.userId,
		metadata: {
			previousEmail: result.previousEmail,
			newEmail: result.newEmail,
			recovery: true,
		},
		ipAddress: auditClientAddress(event),
	});

	// Notify the PREVIOUS address (security signal, consistent with self-service).
	const { subject, html, text } = renderEmailChangedNotificationEmail({
		userName: result.userName,
		previousEmail: result.previousEmail,
		newEmail: result.newEmail,
		supportUrl: config.appUrl,
		locale: result.locale,
	});
	try {
		await queueEmail(result.previousEmail, subject, html, text);
	} catch (err) {
		logger.error('Failed to queue admin email-change notification', {
			targetUserId: result.userId,
			error: err,
		});
	}

	return ok({ message: 'Email updated.', email: result.newEmail });
};
