import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { confirmEmailChange } from '$lib/server/services/email-change';
import { renderEmailChangedNotificationEmail } from '$lib/server/email';
import { queueEmail } from '$lib/server/queues';
import { config } from '$lib/server/config';
import { logger } from '$lib/server/logger';
import { logAuditEvent } from '$lib/server/services/audit';

export const load: PageServerLoad = async ({ url, locals, getClientAddress }) => {
	const token = url.searchParams.get('token');

	if (!token) {
		return { success: false, error: 'Missing confirmation token.' };
	}

	const result = await confirmEmailChange(locals.db, token);

	if ('error' in result) {
		return { success: false, error: result.error };
	}

	// F-06-001: audit trail for the actual email change. Pairs with the
	// account.email_change_requested event so forensics can see request→confirm
	// timelines. previousEmail captured for forensic correlation.
	await logAuditEvent(locals.db, {
		teamId: result.teamId,
		actorId: result.userId,
		action: 'account.email_changed',
		resourceType: 'user',
		resourceId: result.userId,
		metadata: { previousEmail: result.previousEmail, newEmail: result.newEmail },
		ipAddress: getClientAddress(),
	}).catch(() => {});

	// Closes F-01-003 (P0 — Account-Takeover-Vector):
	//   Always notify the PREVIOUS email address that the change happened.
	//   We dispatch through the regular email queue so transient SMTP errors
	//   don't block the redirect — but we also DO NOT swallow the error
	//   silently: the route only logs and continues. The notification mail
	//   itself is the user-facing audit trail; if it fails to send, the
	//   user can still recover via the standard support channel.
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
		// Email queue is BullMQ-backed; queueing failure is rare but
		// possible (Redis blip). The DB change has already committed, so we
		// log and continue rather than rolling back the user's confirmed
		// change. The user sees the success redirect either way.
		logger.error('Failed to queue email-change notification to previous address', {
			userId: locals.user?.id,
			error: err,
		});
	}

	if (locals.user) {
		locals.user = { ...locals.user, email: result.newEmail };
	}

	redirect(303, '/settings/profile?emailChanged=1');
};
