import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { teams, users, collections } from '$lib/server/db/schema';
import { firstRowOrThrow } from '$lib/server/db';
import type { Actions, PageServerLoad } from './$types';
import { renderWelcomeEmail, renderInviteEmail } from '$lib/server/email';
import { logger } from '$lib/server/logger';
import { pseudonymiseEmailForLogs } from '$lib/server/auth/log-pii';
import { queueEmail } from '$lib/server/queues';
import { createInvitation, buildInviteUrl } from '$lib/server/services/invitations';
import { updateUserSystemGroup } from '$lib/server/services/groups';
import { getTeamEmailBranding } from '$lib/server/services/teams';
import { bootstrapTeamGroups } from '$lib/server/setup/bootstrapSystemGroups';

export const load: PageServerLoad = async ({ locals }) => {
	if (locals.user?.teamId) {
		redirect(303, '/home');
	}
	return {};
};

const slugify = (name: string): string =>
	name
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');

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
		const baseSlug = slugify(teamName);

		let slug = baseSlug;
		let attempt = 0;
		while (true) {
			const existing = await locals.db
				.select({ id: teams.id })
				.from(teams)
				.where(eq(teams.slug, slug))
				.limit(1);
			if (existing.length === 0) break;
			attempt++;
			slug = `${baseSlug}-${attempt}`;
		}

		const team = firstRowOrThrow(
			await locals.db
				.insert(teams)
				.values({ name: teamName, slug })
				.returning({ id: teams.id }),
			'onboarding:createTeam'
		);

		// F-03-018c / ADR 0004 Phase 1.3+: do NOT write the deprecated
		// `users.role` column. The system-group membership written below
		// is the source of truth for authorisation. Order matters:
		//   1. Bootstrap system groups so `Admins` exists in the new team
		//      (`migrateUserRoles` is a no-op because the creating user
		//      isn't on the team yet — `teamId` is set in step 2).
		//   2. Attach the user to the new team and flip the
		//      `is_system_admin` lockout-protection flag (independent of
		//      group memberships, can never be lost via group ops).
		//   3. Pivot the user into the `Admins` system group via the
		//      shared service so we get the last-admin guard, transactional
		//      semantics and identical behaviour to the Members UI.
		await bootstrapTeamGroups(locals.db, team.id);

		await locals.db
			.update(users)
			.set({ teamId: team.id, isSystemAdmin: true, updatedAt: new Date() })
			.where(eq(users.id, user.id));

		const adminAssignment = await updateUserSystemGroup(locals.db, user.id, team.id, 'Admins');
		if (!adminAssignment.success) {
			logger.error('Onboarding failed to attach creating user to Admins group', {
				userId: user.id,
				teamId: team.id,
				reason: adminAssignment.reason,
			});
		}

		const [updatedUser] = await locals.db
			.select({ email: users.email, name: users.name })
			.from(users)
			.where(eq(users.id, user.id))
			.limit(1);

		if (updatedUser?.email) {
			const userName = updatedUser.name?.trim() || updatedUser.email.split('@')[0] || 'there';
			const locale = user.locale ?? 'en';
			const { subject, html, text } = renderWelcomeEmail({ userName, teamName, locale });
			try {
				await queueEmail(updatedUser.email, subject, html, text);
			} catch (err) {
				logger.error('Welcome email queue failed after onboarding', {
					err,
					email: updatedUser.email,
				});
			}
		}

		return { step: 'team' as const, success: true, teamId: team.id };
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

		const collection = firstRowOrThrow(
			await locals.db
				.insert(collections)
				.values({
					name: parsed.data.collectionName,
					teamId: locals.user.teamId,
					createdById: locals.user.id,
				})
				.returning({ id: collections.id }),
			'onboarding:createCollection'
		);

		await locals.db
			.update(teams)
			.set({ defaultCollectionId: collection.id, updatedAt: new Date() })
			.where(eq(teams.id, locals.user.teamId));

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
			.map((e) => e.trim().toLowerCase())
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
