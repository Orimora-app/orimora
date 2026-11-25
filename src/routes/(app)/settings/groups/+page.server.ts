import { redirect, fail } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import { can } from '#lib/server/policies/index.ts';
import { capabilityUserFromLocals } from '#lib/server/api-helpers.ts';
import {
	listGroupsWithMemberCount,
	createGroup,
	updateGroup,
	deleteGroup,
	addGroupMember,
	removeGroupMember,
	findGroup,
} from '#lib/server/services/groups.ts';
import { setGroupCapabilities, AdminsGroupProtected } from '#lib/server/services/capabilities.ts';
import { stepUpSatisfied } from '#lib/server/auth/step-up.ts';
import { CAPABILITIES } from '#lib/server/policies/capabilities.ts';
import type { Capability } from '#lib/server/policies/capabilities.ts';
import { listTeamUsers } from '#lib/server/services/users.ts';
import { users } from '#lib/server/db/schema/index.ts';
import { eq, and } from 'drizzle-orm';
import { z } from 'zod';

export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user?.teamId) redirect(303, '/onboarding');

	const cu = capabilityUserFromLocals(locals);
	if (!cu || !can(cu, 'group.manage')) redirect(303, '/settings');

	const [groups, teamMembers] = await Promise.all([
		listGroupsWithMemberCount(locals.db, locals.user.teamId),
		// Cap-gated by `group.manage` check above — admins see full email.
		listTeamUsers(locals.db, locals.user.teamId, { includeEmail: true }),
	]);
	return { groups, capabilities: CAPABILITIES, teamMembers };
};

const CreateGroupSchema = z.object({
	name: z.string().min(1).max(100).trim(),
	description: z.string().max(500).trim().optional(),
	color: z
		.string()
		.regex(/^#[0-9a-fA-F]{6}$/)
		.optional(),
});

const UpdateGroupSchema = z.object({
	id: z.string().uuid(),
	name: z.string().min(1).max(100).trim().optional(),
	description: z.string().max(500).trim().optional().nullable(),
	color: z
		.string()
		.regex(/^#[0-9a-fA-F]{6}$/)
		.optional()
		.nullable(),
});

const GroupIdSchema = z.object({ id: z.string().uuid() });

const MemberSchema = z.object({
	groupId: z.string().uuid(),
	userId: z.string().uuid(),
});

const SetCapabilitiesSchema = z.object({
	groupId: z.string().uuid(),
	capabilities: z.string(),
});

export const actions: Actions = {
	create: async ({ request, locals }) => {
		if (!locals.user?.teamId) return fail(401, { error: 'Unauthorized' });
		const cu = capabilityUserFromLocals(locals);
		if (!cu || !can(cu, 'group.manage'))
			return fail(403, { error: 'Insufficient permissions' });

		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = CreateGroupSchema.safeParse(raw);
		if (!parsed.success)
			return fail(400, { error: parsed.error.issues[0]?.message ?? 'Validation error' });

		await createGroup(locals.db, locals.user.teamId, locals.user.id, parsed.data);
		return { success: true, action: 'create' };
	},

	update: async ({ request, locals }) => {
		if (!locals.user?.teamId) return fail(401, { error: 'Unauthorized' });
		const cu = capabilityUserFromLocals(locals);
		if (!cu || !can(cu, 'group.manage'))
			return fail(403, { error: 'Insufficient permissions' });

		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = UpdateGroupSchema.safeParse(raw);
		if (!parsed.success)
			return fail(400, { error: parsed.error.issues[0]?.message ?? 'Validation error' });

		const { id, ...patch } = parsed.data;
		const updated = await updateGroup(locals.db, id, locals.user.teamId, patch);
		if (!updated) return fail(404, { error: 'Group not found' });
		return { success: true, action: 'update' };
	},

	delete: async ({ request, locals }) => {
		if (!locals.user?.teamId) return fail(401, { error: 'Unauthorized' });
		const cu = capabilityUserFromLocals(locals);
		if (!cu || !can(cu, 'group.manage'))
			return fail(403, { error: 'Insufficient permissions' });

		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = GroupIdSchema.safeParse(raw);
		if (!parsed.success)
			return fail(400, { error: parsed.error.issues[0]?.message ?? 'Validation error' });

		const deleted = await deleteGroup(locals.db, parsed.data.id, locals.user.teamId);
		if (!deleted) return fail(404, { error: 'Group not found or is a system group' });
		return { success: true, action: 'delete' };
	},

	addMember: async (event) => {
		const { request, locals } = event;
		if (!locals.user?.teamId) return fail(401, { error: 'Unauthorized' });
		const cu = capabilityUserFromLocals(locals);
		if (!cu || !can(cu, 'member.manage_groups'))
			return fail(403, { error: 'Insufficient permissions' });

		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = MemberSchema.safeParse(raw);
		if (!parsed.success)
			return fail(400, { error: parsed.error.issues[0]?.message ?? 'Validation error' });

		const teamId = locals.user.teamId;

		// Verify group belongs to this team (IDOR protection)
		const group = await findGroup(locals.db, parsed.data.groupId, teamId);
		if (!group) return fail(404, { error: 'Group not found' });

		// F2 (audit 2026-06-01): granting Admins (all caps) requires `group.manage`
		// (admins only) — `member.manage_groups` (Editors) must not escalate.
		if (group.isSystem && group.name === 'Admins' && !can(cu, 'group.manage'))
			return fail(403, {
				error: 'Only an administrator can add a member to the Admins group.',
			});

		// E2.6 step-up: adding to a system group is privilege escalation — gate it.
		if (group.isSystem && !(await stepUpSatisfied(event)))
			return fail(403, {
				error: 'Please re-verify your identity to continue.',
				stepUpRequired: true,
			});

		// Verify target user is a member of the same team
		const [targetUser] = await locals.db
			.select({ id: users.id })
			.from(users)
			.where(and(eq(users.id, parsed.data.userId), eq(users.teamId, teamId)))
			.limit(1);
		if (!targetUser) return fail(404, { error: 'User not found in this team' });

		await addGroupMember(locals.db, parsed.data.groupId, parsed.data.userId);
		return { success: true, action: 'addMember' };
	},

	removeMember: async ({ request, locals }) => {
		if (!locals.user?.teamId) return fail(401, { error: 'Unauthorized' });
		const cu = capabilityUserFromLocals(locals);
		if (!cu || !can(cu, 'member.manage_groups'))
			return fail(403, { error: 'Insufficient permissions' });

		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = MemberSchema.safeParse(raw);
		if (!parsed.success)
			return fail(400, { error: parsed.error.issues[0]?.message ?? 'Validation error' });

		const result = await removeGroupMember(
			locals.db,
			parsed.data.groupId,
			parsed.data.userId,
			locals.user.teamId
		);
		if (!result.success) {
			if (result.reason === 'last_admin')
				return fail(409, { error: 'Cannot remove the last admin' });
			if (result.reason === 'owner_protected')
				return fail(409, {
					error: 'The team owner cannot be removed from an admin group.',
				});
			return fail(404, { error: 'Member not found' });
		}
		return { success: true, action: 'removeMember' };
	},

	setCapabilities: async ({ request, locals }) => {
		if (!locals.user?.teamId) return fail(401, { error: 'Unauthorized' });
		const cu = capabilityUserFromLocals(locals);
		if (!cu || !can(cu, 'group.manage'))
			return fail(403, { error: 'Insufficient permissions' });

		const formData = await request.formData();
		const raw = Object.fromEntries(formData.entries());
		const parsed = SetCapabilitiesSchema.safeParse(raw);
		if (!parsed.success)
			return fail(400, { error: parsed.error.issues[0]?.message ?? 'Validation error' });

		// Verify group belongs to this team (IDOR protection)
		const group = await findGroup(locals.db, parsed.data.groupId, locals.user.teamId);
		if (!group) return fail(404, { error: 'Group not found' });

		// Admins system group cannot have capabilities removed
		if (group.isSystem && group.name.toLowerCase() === 'admins') {
			return fail(403, { error: 'Cannot modify capabilities of the Admins system group' });
		}

		let caps: Capability[];
		try {
			const arr = JSON.parse(parsed.data.capabilities);
			if (!Array.isArray(arr)) throw new Error('Not an array');
			// Filter to only valid capabilities to prevent injecting arbitrary strings
			caps = arr.filter((c): c is Capability => CAPABILITIES.includes(c as Capability));
		} catch {
			return fail(400, { error: 'Invalid capabilities format' });
		}

		try {
			await setGroupCapabilities(locals.db, parsed.data.groupId, caps);
		} catch (err) {
			if (err instanceof AdminsGroupProtected) {
				return fail(403, {
					error: 'Cannot modify capabilities of the Admins system group',
				});
			}
			throw err;
		}
		return { success: true, action: 'setCapabilities' };
	},
};
