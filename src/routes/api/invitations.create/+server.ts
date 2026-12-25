import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	logAuditFromEvent,
	auditClientAddress,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { normalizeEmail } from '#lib/server/utils/normalize-email.ts';
import {
	createInvitation,
	buildInviteUrl,
	InvitationDomainError,
} from '#lib/server/services/invitations.ts';
import { renderInviteEmail } from '#lib/server/email/index.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { logger } from '#lib/server/logger.ts';
import { getTeamEmailBranding } from '#lib/server/services/teams.ts';
import { auditBestEffort } from '#lib/server/services/audit.ts';

const Schema = z.object({
	email: z.string().email(),
	role: z.enum(['member', 'viewer']).default('member'),
});

/**
 * F-03-031 — invitation email-bomb defense.
 *
 * Two layers (BOTH must pass):
 *  - per-team bucket: stops a single compromised inviter from blasting an
 *    entire address book.
 *  - per-recipient bucket (normalised email): caps how many invites land in
 *    a given victim's inbox over a longer window — even when the spam
 *    originates from MULTIPLE teams or compromised inviters.
 *
 * Numbers are deliberately conservative. Adjust per real-world usage; the
 * limit-window pair lives here so ops can tune one place.
 */
const INVITE_TEAM_MAX = 30;
const INVITE_TEAM_WINDOW_SEC = 60 * 30; // 30 min
const INVITE_EMAIL_MAX = 5;
const INVITE_EMAIL_WINDOW_SEC = 60 * 60 * 24; // 24 h

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);

	if (!can(capabilityUser, 'member.invite')) {
		return fail('Insufficient permissions', 403);
	}

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	}

	const { email, role } = parsed.data;
	// Normalise so `Foo@Example.com ` and `foo@example.com` share the
	// same bucket. (We intentionally only lower-case + trim; no Gmail
	// dot-stripping, since that would over-bucket distinct corporate
	// inboxes.)
	const normalisedEmail = normalizeEmail(email);
	const db = event.locals.db;

	// Per-team throttle. Auth + cost-bound (sends real email + creates DB
	// rows) → fail-CLOSED on Redis-down (F-03-012 contract).
	const teamLimit = await checkRateLimit(`invite:team:${user.teamId}`, {
		max: INVITE_TEAM_MAX,
		window: INVITE_TEAM_WINDOW_SEC,
		failClosed: true,
	});
	if (!teamLimit.allowed) {
		logger.warn('Invitation team rate-limit exceeded', {
			teamId: user.teamId,
			inviterId: user.id,
		});
		return fail(
			`Invitation throttled: this team has hit the per-team limit (${INVITE_TEAM_MAX} per ${INVITE_TEAM_WINDOW_SEC / 60} min). Try again later.`,
			429
		);
	}

	const emailLimit = await checkRateLimit(`invite:email:${normalisedEmail}`, {
		max: INVITE_EMAIL_MAX,
		window: INVITE_EMAIL_WINDOW_SEC,
		failClosed: true,
	});
	if (!emailLimit.allowed) {
		logger.warn('Invitation per-recipient rate-limit exceeded (email-bomb defense)', {
			recipientHash:
				normalisedEmail.slice(0, 3) + '…@' + (normalisedEmail.split('@')[1] ?? '?'),
			teamId: user.teamId,
		});
		// Generic message: do NOT confirm/deny whether the address has been
		// invited before (would leak existing user/invite presence).
		return fail('Invitation throttled. Please try again later.', 429);
	}

	try {
		const { teamName, brandColor, logoUrl } = await getTeamEmailBranding(db, user.teamId);

		const { token, id: invitationId } = await createInvitation(
			db,
			user.teamId,
			user.id,
			email,
			role
		);
		const inviteUrl = buildInviteUrl(token);

		const { subject, html, text } = renderInviteEmail({
			inviterName: user.name || user.email,
			teamName,
			inviteUrl,
			locale: user.locale ?? 'en',
			brandColor,
			logoUrl,
		});

		await queueEmail(email, subject, html, text);

		// F-06-001: audit trail — invitations are the primary onboarding vector
		// AND a potential exfiltration vector (invite an external party to access
		// internal data). Both invite + role assignment captured.
		await auditBestEffort(db, {
			teamId: user.teamId,
			actorId: user.id,
			action: 'invitation.create',
			resourceType: 'invitation',
			resourceId: invitationId,
			metadata: { email, role },
			ipAddress: auditClientAddress(event),
		});

		return ok({ email });
	} catch (err) {
		if (err instanceof InvitationDomainError) {
			// E1.1: record the denied attempt for the audit trail.
			await logAuditFromEvent(event, {
				action: 'invitation.create',
				resourceType: 'invitation',
				metadata: { email, role },
				outcome: 'denied',
				severity: 'warning',
			});
			return fail(err.message, 400);
		}
		const message = err instanceof Error ? err.message : 'Could not send invitation';
		return fail(message);
	}
};
