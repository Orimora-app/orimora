import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	logAuditFromEvent,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { updateUserSystemGroup } from '#lib/server/services/groups.ts';
import { SYSTEM_GROUP_NAMES } from '#lib/server/policies/capabilities.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import { z } from 'zod';

/**
 * F-03-018 — the cap-precise successor to `/api/users.updateRole`.
 *
 * Accepts a target system-group name (`Admins`/`Editors`/`Members`/
 * `Viewers`) and pivots the user's *system*-group membership in one
 * transaction. Custom-group memberships and `users.isSystemAdmin`
 * stay untouched — see `updateUserSystemGroup` for the full
 * contract.
 *
 * Auth: `member.manage_groups` capability (same gate as the legacy
 * route, which already used cap-based auth post F-02-007).
 *
 * Self-modification is blocked at the route layer: an admin
 * accidentally moving themselves out of `Admins` is the only way a
 * single API call can lock the caller out, and the UX is universally
 * "let me undo via another admin". The route-level guard matches the
 * UI guard in `/settings/members` and the legacy route's behaviour.
 */
const schema = z.object({
	userId: z.string().uuid(),
	systemGroup: z.enum(SYSTEM_GROUP_NAMES),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'member.manage_groups')) return fail('Insufficient permissions', 403);

	// E2.6: privilege changes require a recent step-up.
	await requireStepUp(event);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	// F2 (audit 2026-06-01): granting the Admins group confers ALL capabilities, so
	// `member.manage_groups` alone (held by Editors) must not be a path to it —
	// otherwise an Editor self-promotes to admin. Granting Admins requires
	// `group.manage` (held only by admins).
	if (parsed.data.systemGroup === 'Admins' && !can(capabilityUser, 'group.manage')) {
		return fail('Only an administrator can grant the Admins group.', 403);
	}

	if (parsed.data.userId === user.id && parsed.data.systemGroup !== 'Admins') {
		return fail('You cannot remove yourself from the Admins group.', 422);
	}

	const result = await updateUserSystemGroup(
		event.locals.db,
		parsed.data.userId,
		user.teamId,
		parsed.data.systemGroup
	);
	if (!result.success) {
		if (result.reason === 'user_not_found') return fail('User not found', 404);
		if (result.reason === 'group_not_found')
			return fail('System group not provisioned for this team', 422);
		if (result.reason === 'last_admin') return fail('Cannot remove the last admin', 422);
		if (result.reason === 'owner_protected')
			return fail('The team owner cannot be demoted. Transfer ownership first.', 422);
	}

	// F-06-001: audit trail — system-group changes are THE primary
	// privilege-escalation vector (Admins/Editors/Members/Viewers).
	if (result.success) {
		// F10 (audit): logAuditFromEvent warns on write failure rather than silently
		// dropping the forensic record of a privilege change.
		await logAuditFromEvent(event, {
			action: 'user.update_system_group',
			resourceType: 'user',
			resourceId: parsed.data.userId,
			metadata: { systemGroup: parsed.data.systemGroup },
		});
	}

	return ok(result.success ? result.user : null);
};
