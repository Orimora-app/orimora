import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { revokeShare } from '#lib/server/services/shares.ts';
import { z } from 'zod';

const schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	// F-03-009 — symmetric capability gate (see sibling shares.update).
	// Revoking a public share is roughly equivalent in trust to publishing
	// one; Viewer should not be able to silently revoke an Editor's share.
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'document.create')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const revoked = await revokeShare(event.locals.db, parsed.data.id, user.teamId);
	if (!revoked) return fail('Share not found', 404);
	return ok({ success: true });
};
