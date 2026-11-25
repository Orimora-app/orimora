import type { RequestHandler } from '@sveltejs/kit';
import { ok, requireCapabilityUser } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { listTeamUsers } from '#lib/server/services/users.ts';

/**
 * Capabilities that grant visibility of team-member emails (F-03-034).
 *
 * Email is PII (DSGVO) and used to be returned to every authenticated
 * caller — including Viewers and external Members with a limited
 * Collection-Access scope. That's an unjustified leak: a Viewer's
 * legitimate UI needs are @-mention names and avatars, not a full
 * team address book ready for phishing.
 *
 * Any one of these capabilities means "you are in a member-management
 * or sharing context where disambiguating users by email is part of
 * the job":
 *
 *   - settings.team_edit          — full team admin
 *   - member.invite               — invitation flow (verify recipient)
 *   - member.suspend              — admin moderation
 *   - member.manage_groups        — group admin disambiguates users
 *   - group.manage                — same
 *   - collection.manage_permissions — opens CollectionAccessModal
 *   - tag.manage_permissions       — per-tag ACL editor
 *
 * Editors (default) hold the manage_groups / manage_permissions
 * caps and therefore still see emails; Members and Viewers do not.
 * Owner-bypass on a single Collection does NOT grant email
 * visibility — that's intentional. A Collection-Owner who is also
 * a Member sees @-mention names but no global address book.
 */
const EMAIL_VISIBILITY_CAPS = [
	'settings.team_edit',
	'member.invite',
	'member.suspend',
	'member.manage_groups',
	'group.manage',
	'collection.manage_permissions',
	'tag.manage_permissions',
] as const;

export const GET: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	const includeEmail = EMAIL_VISIBILITY_CAPS.some((cap) => can(capabilityUser, cap));
	// Branch at the call-site so the overload picks the precise return
	// shape — the unioned `boolean` cannot satisfy either literal.
	const members = includeEmail
		? await listTeamUsers(event.locals.db, user.teamId, { includeEmail: true })
		: await listTeamUsers(event.locals.db, user.teamId);
	return ok(members);
};
