import { json } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody } from '$lib/server/api-helpers';
import { requireStepUp } from '$lib/server/auth/step-up';
import { can } from '$lib/server/policies';
import { updateUserSystemGroup, LEGACY_ROLE_TO_SYSTEM_GROUP } from '$lib/server/services/groups';
import { logAuditEvent } from '$lib/server/services/audit';
import { z } from 'zod';

/**
 * F-03-018 / ADR 0004 — DEPRECATED.
 *
 * Pre-fix behaviour: wrote the deprecated `users.role` column directly
 * via `updateUserRole`, leaving `group_memberships` out of sync with
 * the legacy column. After Phase 1.3 (`SessionUser.role` removal)
 * nothing reads that column for authorisation any more, but
 * external/automation callers (n8n, MCP scripts, Bash recipes) still
 * POST here with `{ userId, role: 'admin'|'member'|'viewer' }`.
 *
 * Post-fix: the request is forwarded to `updateUserSystemGroup` after
 * mapping the legacy role enum to the equivalent system-group name
 * via `LEGACY_ROLE_TO_SYSTEM_GROUP`. The wire shape stays the same so
 * existing callers do not break — but every response now carries
 * RFC 8594 `Sunset` + RFC 8288 `Link rel="deprecation"` headers,
 * matching the deprecation pattern set in Phase 1.2 (`/v1/me`).
 *
 * Sunset date: **2026-11-15** (= v0.2.0 cutover, mirrors `/v1/me`’s
 * `role` field). After Sunset the route returns HTTP 410 Gone.
 */
const ROLE_FIELD_SUNSET = new Date(Date.UTC(2026, 10, 15, 0, 0, 0));
const ROLE_FIELD_DEPRECATION_DOC_URL = 'https://docs.orimora.com/guides/api-overview/';

const DEPRECATION_HEADERS: Record<string, string> = {
	Sunset: ROLE_FIELD_SUNSET.toUTCString(),
	Link: `<${ROLE_FIELD_DEPRECATION_DOC_URL}>; rel="deprecation"; type="text/html"`,
	Deprecation: 'true',
};

const okWithSunset = (data: unknown, status = 200) =>
	json({ ok: true, data }, { status, headers: DEPRECATION_HEADERS });

const failWithSunset = (message: string, status = 400) =>
	json({ ok: false, error: message }, { status, headers: DEPRECATION_HEADERS });

const schema = z.object({
	userId: z.string().uuid(),
	role: z.enum(['admin', 'member', 'viewer']),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'member.manage_groups'))
		return failWithSunset('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success)
		return failWithSunset(parsed.error.issues[0]?.message ?? 'Validation error');

	// F2 (audit 2026-06-01): `role: 'admin'` maps to the Admins system group (all
	// caps); granting it requires `group.manage` (admins only), not just
	// `member.manage_groups` (held by Editors).
	if (parsed.data.role === 'admin' && !can(capabilityUser, 'group.manage')) {
		return failWithSunset('Only an administrator can grant the admin role.', 403);
	}

	if (parsed.data.userId === user.id && parsed.data.role !== 'admin') {
		return failWithSunset('You cannot demote yourself.', 422);
	}

	// A3-M-5: this deprecated forwarder bypassed the step-up gate that
	// users.updateSystemGroup has — the #1 privilege-escalation vector. Require
	// recent re-verification, consistent with the canonical route.
	await requireStepUp(event);

	const targetSystemGroup = LEGACY_ROLE_TO_SYSTEM_GROUP[parsed.data.role];

	const result = await updateUserSystemGroup(
		event.locals.db,
		parsed.data.userId,
		user.teamId,
		targetSystemGroup
	);
	if (!result.success) {
		if (result.reason === 'user_not_found') return failWithSunset('User not found', 404);
		if (result.reason === 'group_not_found')
			return failWithSunset('System group not provisioned for this team', 422);
		if (result.reason === 'last_admin')
			return failWithSunset('Cannot remove the last admin', 422);
	}
	if (!result.success) return failWithSunset('Update failed', 422);

	// F-06-001: audit trail — deprecated route, but still privilege-changing.
	// Logged under the new schema (system_group + legacyRole) so post-Sunset
	// log queries do not have to special-case the role field.
	await logAuditEvent(event.locals.db, {
		teamId: user.teamId,
		actorId: user.id,
		action: 'user.update_system_group',
		resourceType: 'user',
		resourceId: parsed.data.userId,
		metadata: {
			systemGroup: targetSystemGroup,
			legacyRole: parsed.data.role,
			via: 'updateRole-deprecated',
		},
		ipAddress: event.getClientAddress(),
	}).catch(() => {});

	return okWithSunset({
		id: result.user.id,
		teamId: result.user.teamId,
		role: parsed.data.role,
		systemGroup: result.user.systemGroup,
	});
};
