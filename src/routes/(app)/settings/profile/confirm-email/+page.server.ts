import { auditClientAddress } from '#lib/server/api-helpers.ts';
import type { PageServerLoad } from './$types';
import { confirmEmailChange } from '#lib/server/services/email-change.ts';
import { renderEmailChangedNotificationEmail } from '#lib/server/email/index.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { config } from '#lib/server/config.ts';
import { logger } from '#lib/server/logger.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

export const load: PageServerLoad = async ({ url, locals, getClientAddress }) => {
	const token = url.searchParams.get('token');

	if (!token) {
		return { state: 'error' as const, error: 'Missing confirmation token.' };
	}

	const result = await confirmEmailChange(locals.db, token);

	if (!result.ok) {
		return { state: 'error' as const, error: result.error };
	}

	// EC-1: only ONE side confirmed so far — the change is not applied yet. Tell
	// the user the other address still has to confirm; nothing else to do here.
	if (result.status !== 'completed') {
		return { state: 'pending' as const };
	}

	// Both sides confirmed → the change has been applied. `success` is present
	// only for the request that actually applied it (so the notification +
	// audit fire exactly once, never on a concurrent duplicate confirmation).
	if (result.success) {
		const s = result.success;

		// F-06-001: audit trail for the actual email change. previousEmail
		// captured for forensic correlation with the request event.
		await auditBestEffort(locals.db, {
			teamId: s.teamId,
			actorId: s.userId,
			action: 'account.email_changed',
			resourceType: 'user',
			resourceId: s.userId,
			metadata: { previousEmail: s.previousEmail, newEmail: s.newEmail },
			ipAddress: auditClientAddress({ getClientAddress }),
		});

		// Closes F-01-003 (P0): always notify the PREVIOUS address that the
		// change completed. Dispatched through the queue so a transient SMTP
		// error doesn't break the page; logged (not swallowed) if queueing fails.
		const { subject, html, text } = renderEmailChangedNotificationEmail({
			userName: s.userName,
			previousEmail: s.previousEmail,
			newEmail: s.newEmail,
			supportUrl: config.appUrl,
			locale: s.locale,
		});
		try {
			await queueEmail(s.previousEmail, subject, html, text);
		} catch (err) {
			logger.error('Failed to queue email-change notification to previous address', {
				userId: s.userId,
				error: err,
			});
		}

		// Keep the live session's email in sync when the confirming user is the
		// account owner (the confirmation may also arrive from the other mailbox).
		if (locals.user && locals.user.id === s.userId) {
			locals.user = { ...locals.user, email: s.newEmail };
		}
	}

	return { state: 'success' as const };
};
