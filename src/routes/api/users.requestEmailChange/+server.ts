import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, parseBody, ok, fail } from '$lib/server/api-helpers';
import { requireStepUp } from '$lib/server/auth/step-up';
import { requestEmailChange, buildEmailChangeUrl } from '$lib/server/services/email-change';
import { normalizeEmail } from '$lib/server/utils/normalize-email';
import { renderEmailChangeEmail } from '$lib/server/email';
import { queueEmail } from '$lib/server/queues';
import { logAuditEvent } from '$lib/server/services/audit';
import { z } from 'zod';

const schema = z.object({
	email: z.string().email('Invalid email address').max(255),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	// A3-M-8: changing the primary email is account-takeover-adjacent (it can
	// re-bind SSO/magic-link identity) — require recent re-verification.
	await requireStepUp(event);
	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const { email } = parsed.data;

	if (normalizeEmail(email) === normalizeEmail(user.email)) {
		return fail('This is already your current email address.');
	}

	const result = await requestEmailChange(event.locals.db, user.id, email);
	if ('error' in result) return fail(result.error, 409);

	const confirmUrl = buildEmailChangeUrl(result.token);
	const { subject, html, text } = renderEmailChangeEmail({
		userName: user.name || 'there',
		confirmUrl,
		locale: user.locale ?? 'en',
	});

	await queueEmail(email, subject, html, text);

	// F-06-001: audit trail for email-change REQUEST step. Pairs with
	// account.email_changed (logged on confirm) so forensics can detect
	// abandoned requests vs. completed changes. Pseudonymisation is NOT applied
	// here — the actor IS the user, so this leaks no extra information beyond
	// what is already in users.pending_email at the same moment.
	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'account.email_change_requested',
		resourceType: 'user',
		resourceId: user.id,
		metadata: { newEmail: email },
		ipAddress: event.getClientAddress(),
	}).catch(() => {});

	return ok({ message: 'Confirmation email sent. Please check your inbox.' });
};
