import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { updateShare, updateShareSchema } from '#lib/server/services/shares.ts';

export const POST: RequestHandler = async (event) => {
	// F-03-009 — symmetric capability gate to `shares.create`. Pre-fix this
	// route was `requireAuth`-only: a Viewer could publish/unpublish or
	// toggle child-doc inclusion on any share their team owned, despite not
	// being allowed to CREATE shares in the first place. Cap match closes
	// the asymmetry. (Service still pins teamId in the WHERE.)
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'document.create')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = updateShareSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const share = await updateShare(event.locals.db, parsed.data.id, user.teamId, {
		published: parsed.data.published,
		includeChildDocuments: parsed.data.includeChildDocuments,
	});
	if (!share) return fail('Share not found', 404);
	return ok(share);
};
