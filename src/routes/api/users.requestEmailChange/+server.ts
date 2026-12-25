import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, parseBody, ok, fail, auditClientAddress } from '#lib/server/api-helpers.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import {
	requestEmailChange,
	buildEmailChangeUrl,
	buildEmailRejectUrl,
} from '#lib/server/services/email-change.ts';
import { normalizeEmail } from '#lib/server/utils/normalize-email.ts';
import {
	renderEmailChangeEmail,
	renderEmailChangeAuthorizeEmail,
} from '#lib/server/email/index.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { z } from 'zod';

const schema = z.object({
	email: z.string().email('Invalid email address').max(255),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	// A3-M-8: changing the primary email is account-takeover-adjacent (it can
	// re-bind SSO/magic-link identity) — require recent re-verification.
	await requireStepUp(event);

	// EC-1: an email-change request fans out a mail to the user's CURRENT address
	// (the authorisation/early-warning mail), so a loose endpoint could be abused
	// to spam the old mailbox. Dedicated per-user bucket; fail-closed so a Redis
	// blip can't open the spam vector.
	const rl = await checkRateLimit(`email-change:${user.id}`, {
		max: 5,
		window: 3600,
		failClosed: true,
	});
	if (!rl.allowed) {
		return fail('Too many email-change requests. Please try again later.', 429);
	}

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const { email } = parsed.data;

	if (normalizeEmail(email) === normalizeEmail(user.email)) {
		return fail('This is already your current email address.');
	}

	const result = await requestEmailChange(event.locals.db, user.id, email);
	if ('error' in result) return fail(result.error, 409);

	const locale = user.locale ?? 'en';
	const userName = user.name || 'there';

	// Verification mail → NEW address (proves the user controls the destination).
	const verify = renderEmailChangeEmail({
		userName,
		confirmUrl: buildEmailChangeUrl(result.newToken),
		locale,
	});
	await queueEmail(email, verify.subject, verify.html, verify.text);

	// Authorisation + early-warning mail → OLD/current address. The change cannot
	// apply unless this side approves, so a hijacked session alone can't complete
	// the swap; the "reject" link lets the real owner abort immediately.
	const authorize = renderEmailChangeAuthorizeEmail({
		userName,
		newEmail: email,
		authorizeUrl: buildEmailChangeUrl(result.oldToken),
		rejectUrl: buildEmailRejectUrl(result.oldToken),
		locale,
	});
	await queueEmail(user.email, authorize.subject, authorize.html, authorize.text);

	// F-06-001: audit trail for the email-change REQUEST step. Pairs with
	// account.email_changed (logged on confirm) so forensics can detect
	// abandoned requests vs. completed changes.
	await auditBestEffort(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'account.email_change_requested',
		resourceType: 'user',
		resourceId: user.id,
		metadata: { newEmail: email },
		ipAddress: auditClientAddress(event),
	});

	return ok({ message: 'Confirmation emails sent. Check both your current and new inbox.' });
};
