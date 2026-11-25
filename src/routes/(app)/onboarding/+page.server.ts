import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import type { Actions, PageServerLoad } from './$types';
import { renderWelcomeEmail, renderInviteEmail } from '#lib/server/email/index.ts';
import { logger } from '#lib/server/logger.ts';
import { pseudonymiseEmailForLogs } from '#lib/server/auth/log-pii.ts';
import { mapAppError } from '#lib/server/api-helpers.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { createInvitation, buildInviteUrl } from '#lib/server/services/invitations.ts';
import { getTeamEmailBranding, updateTeam } from '#lib/server/services/teams.ts';
import { createCollection } from '#lib/server/services/collections.ts';
import { provisionTeamForOwner } from '#lib/server/services/provision-team.ts';
import { normalizeEmail } from '#lib/server/utils/normalize-email.ts';

export const load: PageServerLoad = async ({ locals }) => {
	if (locals.user?.teamId) {
		redirect(303, '/home');
	}
	return {};
};

const teamSchema = z.object({
	teamName: z
		.string()
		.min(2, 'Team name must be at least 2 characters')
		.max(50, 'Team name must be at most 50 characters')
		.trim(),
});

const collectionSchema = z.object({
	collectionName: z.string().min(1, 'Collection name is required').max(100).trim(),
});

const inviteSchema = z.object({
	emails: z.string().max(2000),
});

export const actions: Actions = {
	createTeam: async ({ request, locals }) => {
		// F-10-009: form actions are not protected by the layout load guard;
		// we must verify auth explicitly here before using locals.user.
		const user = locals.user;
		if (!user) return fail(401, { step: 'team' as const, error: 'Not authenticated' });

		const data = Object.fromEntries(await request.formData());
		const parsed = teamSchema.safeParse(data);

		if (!parsed.success) {
			return fail(400, {
				step: 'team' as const,
				error: parsed.error.issues[0]?.message ?? 'Invalid team name',
				teamName: String(data.teamName ?? ''),
			});
		}

		const { teamName } = parsed.data;

		// Team + system groups + owner-as-admin are provisioned atomically in the
		// use-case (no partial team on failure); the route only orchestrates the
		// HTTP shape and the post-commit welcome email.
		const { teamId, ownerEmail, ownerName } = await provisionTeamForOwner(locals.db, {
			ownerId: user.id,
			teamName,
		});

		if (ownerEmail) {
			const userName = ownerName?.trim() || ownerEmail.split('@')[0] || 'there';
			const locale = user.locale ?? 'en';
			const { subject, html, text } = renderWelcomeEmail({ userName, teamName, locale });
			try {
				await queueEmail(ownerEmail, subject, html, text);
			} catch (err) {
				// No PII in the logger (M-7): the email address is omitted.
				logger.error('Welcome email queue failed after onboarding', { err });
			}
		}

		return { step: 'team' as const, success: true, teamId };
	},

	createCollection: async ({ request, locals }) => {
		if (!locals.user?.teamId) {
			return fail(400, { step: 'collection' as const, error: 'Team not created yet' });
		}

		const data = Object.fromEntries(await request.formData());
		const parsed = collectionSchema.safeParse(data);

		if (!parsed.success) {
			return fail(400, {
				step: 'collection' as const,
				error: parsed.error.issues[0]?.message ?? 'Invalid name',
				collectionName: String(data.collectionName ?? ''),
			});
		}

		const collection = await createCollection(locals.db, {
			name: parsed.data.collectionName,
			teamId: locals.user.teamId,
			createdById: locals.user.id,
		});
		await updateTeam(locals.db, locals.user.teamId, { defaultCollectionId: collection.id });

		return { step: 'collection' as const, success: true };
	},

	inviteMembers: async ({ request, locals }) => {
		if (!locals.user?.teamId) {
			return fail(400, { step: 'invite' as const, error: 'Team not created yet' });
		}

		const data = Object.fromEntries(await request.formData());
		const parsed = inviteSchema.safeParse(data);

		if (!parsed.success) {
			return fail(400, { step: 'invite' as const, error: 'Invalid input' });
		}

		const rawEmails = parsed.data.emails
			.split(/[,;\n]+/)
			.map((e) => normalizeEmail(e))
			.filter((e) => e.length > 0);

		const emailSchema = z.string().email();
		const validEmails = rawEmails.filter((e) => emailSchema.safeParse(e).success);

		const { teamName, brandColor, logoUrl } = await getTeamEmailBranding(
			locals.db,
			locals.user.teamId
		);

		for (const email of validEmails.slice(0, 10)) {
			try {
				const { token } = await createInvitation(
					locals.db,
					locals.user.teamId,
					locals.user.id,
					email,
					'member'
				);
				const inviteUrl = buildInviteUrl(token);
				const { subject, html, text } = renderInviteEmail({
					inviterName: locals.user.name || locals.user.email,
					teamName,
					inviteUrl,
					locale: locals.user.locale ?? 'en',
					brandColor,
					logoUrl,
				});
				await queueEmail(email, subject, html, text);
			} catch (err) {
				const msg = err instanceof Error ? err.message : 'Unknown error';
				logger.warn('Onboarding invite failed', {
					emailHash: pseudonymiseEmailForLogs(email),
					error: msg,
				});
				// H-1: a per-invite domain error (e.g. already a member) is expected
				// in this best-effort batch; anything unclassified (DB/queue infra)
				// must still escalate rather than vanish into a warn-and-continue.
				if (!mapAppError(err))
					getErrorTracker().captureException(err, {
						level: 'error',
						transaction: 'onboarding.invite',
					});
			}
		}

		redirect(303, '/home');
	},

	skip: async ({ locals }) => {
		if (!locals.user?.teamId) {
			return fail(400, { error: 'Team not created yet' });
		}
		redirect(303, '/home');
	},
};
