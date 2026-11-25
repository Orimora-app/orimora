/**
 * POST /api/apiKeys.transferOwnership.accept — accept a pending transfer (E7).
 * Cookie-session only. Only the designated recipient may accept (enforced in the
 * service). Capability-gated: you may only take ownership of a key if you are
 * allowed to manage API keys (`developer.api_key`) — this is also the recipient's
 * conscious consent to lend the key their permissions (threat T-E7-1). Optional
 * `rotateToken` mints a fresh token (Variante B), returned once.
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
import { acceptOwnershipTransfer } from '#lib/server/services/api-key-ownership.ts';

const Schema = z.object({
	transferId: z.string().uuid(),
	rotateToken: z.boolean().optional(),
});

export const POST: RequestHandler = async (event) => {
	requireUser(event);
	const cu = capabilityUserFromLocals(event.locals);
	if (!can(cu, 'developer.api_key')) return fail('Insufficient permissions', 403);
	await requireStepUp(event);

	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const { transfer, newToken } = await acceptOwnershipTransfer(
			event.locals.db,
			toServiceActor(event),
			parsed.data
		);
		// `token` is the freshly minted secret — shown ONCE, only when rotation was requested.
		return ok({
			id: transfer.id,
			status: transfer.status,
			...(newToken ? { token: newToken } : {}),
		});
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
