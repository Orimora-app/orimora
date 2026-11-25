import { listTeamUserIdsWithSignInLink } from '#lib/server/services/sign-in-identities.ts';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { listTeamUsers } from '#lib/server/services/users.ts';
import { listTeamUserIdsWithMfa } from '#lib/server/services/mfa.ts';
import {
	createInvitation,
	buildInviteUrl,
	listPendingInvitations,
	revokeInvitation,
} from '#lib/server/services/invitations.ts';
import { renderInviteEmail } from '#lib/server/email/index.ts';
import { queueEmail } from '#lib/server/queues/index.ts';
import { z } from 'zod';
import { and, eq, gt } from 'drizzle-orm';
import { invitations, groupMemberships, groups } from '#lib/server/db/schema/index.ts';
import { getTeamEmailBranding } from '#lib/server/services/teams.ts';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals, mapAppError } from '#lib/server/api-helpers.ts';
import { getErrorTracker } from '#lib/server/observability/error-tracker.ts';
import {
	listGroups,
	updateUserSystemGroup,
	LEGACY_ROLE_TO_SYSTEM_GROUP,
} from '#lib/server/services/groups.ts';
import { getTeamOwnerId } from '#lib/server/services/member-protection.ts';

const InviteSchema = z.object({
	email: z.string().email('Invalid email'),
	role: z.enum(['member', 'viewer']).default('member'),
});

const UpdateRoleSchema = z.object({
	userId: z.string().uuid(),
	role: z.enum(['admin', 'member', 'viewer']),
});

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	const teamId = locals.user.teamId;
	const cu = capabilityUserFromLocals(locals);
	const canInvite = can(cu, 'member.invite');

	const canManageGroups = can(cu, 'member.manage_groups');
	const canResetMfa = can(cu, 'member.suspend');

	const [members, pendingInvites, allGroups, memberGroupRows, ownerUserId] = await Promise.all([
		// Settings page: caller passes own caps below; the page itself is
		// the members-admin surface and needs full emails for the list.
		listTeamUsers(locals.db, teamId, { includeEmail: true }),
		canInvite ? listPendingInvitations(locals.db, teamId) : Promise.resolve([]),
		listGroups(locals.db, teamId),
		// Load all group memberships for the team in one query
		locals.db
			.select({
				userId: groupMemberships.userId,
				groupId: groupMemberships.groupId,
				groupName: groups.name,
				groupColor: groups.color,
			})
			.from(groupMemberships)
			.innerJoin(groups, eq(groupMemberships.groupId, groups.id))
			.where(eq(groups.teamId, teamId)),
		getTeamOwnerId(locals.db, teamId),
	]);

	// Index memberships by userId for O(1) lookups in template
	const memberGroupsMap: Record<
		string,
		Array<{ groupId: string; groupName: string; groupColor: string | null }>
	> = {};
	for (const row of memberGroupRows) {
		const bucket = memberGroupsMap[row.userId] ?? (memberGroupsMap[row.userId] = []);
		bucket.push({
			groupId: row.groupId,
			groupName: row.groupName,
			groupColor: row.groupColor,
		});
	}

	// Admin reset of a lost second factor: offered for members who have TOTP,
	// never for oneself (security settings) and never for the owner, whom only
	// the reset from the server reaches. The endpoint enforces the same rules.
	const mfaResettableUserIds = canResetMfa
		? (await listTeamUserIdsWithMfa(locals.db, teamId)).filter(
				(id) => id !== locals.user?.id && id !== ownerUserId
			)
		: [];

	// Removing a member's links to external sign-in providers: offered where a
	// link exists, never for the owner. The endpoint enforces the same rules.
	const signInUnlinkableUserIds = canResetMfa
		? (await listTeamUserIdsWithSignInLink(locals.db, teamId)).filter(
				(id) => id === locals.user?.id || id !== ownerUserId
			)
		: [];

	return {
		members,
		pendingInvites,
		mfaResettableUserIds,
		signInUnlinkableUserIds,
		canInvite,
		canManageGroups,
		allGroups,
		memberGroupsMap,
		ownerUserId,
	};
};

export const actions: Actions = {
	inviteMember: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'member.invite')) return { inviteError: 'Insufficient permissions' };
		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = InviteSchema.safeParse(raw);
		if (!parsed.success) return { inviteError: parsed.error.issues[0]?.message };

		const db = locals.db;
		const teamId = locals.user!.teamId!;

		try {
			const { teamName, brandColor, logoUrl } = await getTeamEmailBranding(db, teamId);

			const { token } = await createInvitation(
				db,
				teamId,
				locals.user!.id,
				parsed.data.email,
				parsed.data.role
			);
			const inviteUrl = buildInviteUrl(token);
			const { subject, html, text } = renderInviteEmail({
				inviterName: locals.user!.name || locals.user!.email,
				teamName,
				inviteUrl,
				locale: locals.user!.locale ?? 'en',
				brandColor,
				logoUrl,
			});
			await queueEmail(parsed.data.email, subject, html, text);
			return { inviteSuccess: true, invitedEmail: parsed.data.email };
		} catch (err) {
			// H-1 + no raw-error leak: surface classified domain messages; escalate
			// anything unclassified (DB/queue infra) and answer generically.
			const mapped = mapAppError(err);
			if (!mapped)
				getErrorTracker().captureException(err, {
					level: 'error',
					transaction: 'members.invite',
				});
			return { inviteError: mapped?.message ?? 'Could not send invitation' };
		}
	},

	revokeInvite: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'member.invite')) return { inviteError: 'Insufficient permissions' };
		const formData = await request.formData();
		const id = formData.get('id') as string;
		if (!id) return { inviteError: 'Missing invitation ID' };
		await revokeInvitation(locals.db, id, locals.user!.teamId!);
		return { revokeSuccess: true };
	},

	resendInvite: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'member.invite')) return { inviteError: 'Insufficient permissions' };
		const formData = await request.formData();
		const id = formData.get('id') as string;
		if (!id) return { inviteError: 'Missing invitation ID' };

		const db = locals.db;
		const teamId = locals.user!.teamId!;

		const [inv] = await db
			.select({
				email: invitations.email,
				role: invitations.role,
			})
			.from(invitations)
			.where(
				and(
					eq(invitations.id, id),
					eq(invitations.teamId, teamId),
					eq(invitations.status, 'pending'),
					gt(invitations.expiresAt, new Date())
				)
			)
			.limit(1);

		if (!inv) return { inviteError: 'Invitation not found or expired' };

		try {
			const { teamName, brandColor, logoUrl } = await getTeamEmailBranding(db, teamId);

			const role = inv.role === 'viewer' ? 'viewer' : 'member';
			const { token } = await createInvitation(db, teamId, locals.user!.id, inv.email, role);
			const inviteUrl = buildInviteUrl(token);
			const { subject, html, text } = renderInviteEmail({
				inviterName: locals.user!.name || locals.user!.email,
				teamName,
				inviteUrl,
				locale: locals.user!.locale ?? 'en',
				brandColor,
				logoUrl,
			});
			await queueEmail(inv.email, subject, html, text);
			return { resendSuccess: true, resentEmail: inv.email };
		} catch (err) {
			// H-1 + no raw-error leak (see magicLink action / invite above).
			const mapped = mapAppError(err);
			if (!mapped)
				getErrorTracker().captureException(err, {
					level: 'error',
					transaction: 'members.resendInvite',
				});
			return { inviteError: mapped?.message ?? 'Could not resend invitation' };
		}
	},

	updateMemberRole: async ({ request, locals }) => {
		const cu = capabilityUserFromLocals(locals);
		if (!can(cu, 'member.manage_groups')) return { roleError: 'Insufficient permissions' };
		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = UpdateRoleSchema.safeParse(raw);
		if (!parsed.success) return { roleError: parsed.error.issues[0]?.message };

		// F2 (audit 2026-06-01): granting the admin role (= Admins, all caps)
		// requires `group.manage` (admins only), not just `member.manage_groups`.
		if (parsed.data.role === 'admin' && !can(cu, 'group.manage')) {
			return { roleError: 'Only an administrator can grant the admin role.' };
		}

		// Self-protection is also enforced in `updateUserSystemGroup`’s
		// last-admin guard, but the explicit check yields a kinder UX
		// message and avoids the user accidentally relying on the
		// last-admin guard when another admin still exists.
		if (parsed.data.userId === locals.user!.id) {
			return { roleError: 'You cannot change your own role.' };
		}

		// F-03-018 — was `updateUserRole` which wrote the deprecated
		// `users.role` column. Now pivots system-group memberships so
		// the legacy column stays out of the active write path. Custom
		// groups + `isSystemAdmin` are intentionally preserved.
		const targetSystemGroup = LEGACY_ROLE_TO_SYSTEM_GROUP[parsed.data.role];
		const result = await updateUserSystemGroup(
			locals.db,
			parsed.data.userId,
			locals.user!.teamId!,
			targetSystemGroup
		);
		if (!result.success) {
			if (result.reason === 'user_not_found') return { roleError: 'User not found' };
			if (result.reason === 'group_not_found')
				return { roleError: 'System group not provisioned for this team' };
			if (result.reason === 'last_admin')
				return { roleError: 'Cannot remove the last admin' };
			if (result.reason === 'owner_protected')
				return { roleError: 'The team owner cannot be demoted. Transfer ownership first.' };
		}
		return { roleSuccess: true };
	},
};
