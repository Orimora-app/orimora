import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	logAuditFromEvent,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	findGroup,
	addGroupMember,
	groupCarriesPrivilegedCapability,
} from '#lib/server/services/groups.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import { users } from '#lib/server/db/schema/index.ts';
import { eq, and } from 'drizzle-orm';
import { z } from 'zod';

const schema = z.object({
	groupId: z.string().uuid(),
	userId: z.string().uuid(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'member.manage_groups')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const group = await findGroup(event.locals.db, parsed.data.groupId, user.teamId);
	if (!group) return fail('Group not found', 404);

	// F2 + A3-H-6: adding someone to a group that grants admin-equivalent
	// capabilities is a privilege-escalation path — `member.manage_groups` (held
	// by Editors) must not be a route to it. The old guard only matched the
	// Admins system group BY NAME; a custom group carrying group.manage /
	// settings.* / developer.* slipped through. Gate by CAPABILITY (plus the
	// system-Admins name as a belt-and-braces fallback). Require `group.manage`
	// (admins only), matching `users.updateSystemGroup`.
	const privileged = await groupCarriesPrivilegedCapability(event.locals.db, parsed.data.groupId);
	if (
		(privileged || (group.isSystem && group.name === 'Admins')) &&
		!can(capabilityUser, 'group.manage')
	) {
		return fail('Only an administrator can add a member to a privileged group.', 403);
	}

	// E2.6 step-up: adding a member to a system OR privileged group is a
	// privilege-escalation path — require a recent re-verification (soft gate).
	if (group.isSystem || privileged) await requireStepUp(event);

	// Verify target user belongs to the same team (IDOR protection)
	const [targetUser] = await event.locals.db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.id, parsed.data.userId), eq(users.teamId, user.teamId)))
		.limit(1);
	if (!targetUser) return fail('User not found in this team', 404);

	await addGroupMember(event.locals.db, parsed.data.groupId, parsed.data.userId);

	// F-06-001: audit trail — adding a member to a group grants them all of the
	// group's capabilities (privilege-escalation event). F10 (audit): logAuditFromEvent
	// warns on write failure rather than silently dropping the forensic record.
	await logAuditFromEvent(event, {
		action: 'group.add_member',
		resourceType: 'group',
		resourceId: parsed.data.groupId,
		metadata: { targetUserId: parsed.data.userId },
	});

	return ok({ success: true });
};
