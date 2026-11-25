import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import {
	SignInUnlinkDeniedError,
	unlinkMemberSignIn,
} from '#lib/server/services/sign-in-identities.ts';

const schema = z.object({ userId: z.string().uuid() });

/**
 * Removes a member's links to external sign-in providers, so that a sign-in
 * refused as `identity_mismatch` can be linked anew. Team-scoped, gated on
 * member management, behind a fresh step-up, audited
 * (`user.sign_in_unlinked`). The rules live in `unlinkMemberSignIn`; a refusal
 * carries `details.reason` so the members page can explain it.
 */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'member.suspend')) return fail('Insufficient permissions', 403);

	const parsed = schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	// Whoever signs in next with the member's address gets the account, so this
	// asks for the same proof as stripping a second factor.
	await requireStepUp(event);

	try {
		const removed = await unlinkMemberSignIn(event.locals.db, {
			actorId: user.id,
			teamId: user.teamId,
			targetUserId: parsed.data.userId,
			ipAddress: event.getClientAddress(),
		});
		return ok({ removed });
	} catch (err) {
		if (err instanceof SignInUnlinkDeniedError) {
			return fail(err.message, err.reason === 'not_found' ? 404 : 403, {
				reason: err.reason,
			});
		}
		throw err;
	}
};
