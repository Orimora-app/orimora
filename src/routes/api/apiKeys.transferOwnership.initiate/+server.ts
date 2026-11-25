/**
 * POST /api/apiKeys.transferOwnership.initiate — propose an ownership transfer (E7).
 * Cookie-session only. Capability-gated like key creation; the service enforces
 * that the actor is the key owner or a team admin and that the recipient is an
 * active team member. Nothing about the key changes until the recipient accepts.
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	capabilityUserFromLocals,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { requireStepUp } from '#lib/server/auth/step-up.ts';
import { initiateOwnershipTransfer } from '#lib/server/services/api-key-ownership.ts';

const Schema = z.object({
	keyId: z.string().uuid(),
	toUserId: z.string().uuid(),
});

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const cu = capabilityUserFromLocals(event.locals);
	if (!can(cu, 'developer.api_key')) return fail('Insufficient permissions', 403);
	// Changing a long-lived credential's owner-binding is sensitive — require a
	// recent step-up (consistent with apiKeys.create).
	await requireStepUp(event);

	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const transfer = await initiateOwnershipTransfer(
			event.locals.db,
			toServiceActor(event),
			parsed.data
		);
		return ok(
			{
				id: transfer.id,
				status: transfer.status,
				toUserId: transfer.toUserId,
				expiresAt: transfer.expiresAt,
			},
			201
		);
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
