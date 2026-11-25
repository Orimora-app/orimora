/**
 * GET /api/apiKeys.transferOwnership.list — pending transfers relevant to the
 * caller (E7): `incoming` (awaiting their acceptance) + `outgoing` (they initiated
 * or own the key). Cookie-session only; team-scoped in the service.
 */
import type { RequestHandler } from '@sveltejs/kit';
import { requireUser, ok, toServiceActor } from '#lib/server/api-helpers.ts';
import { listOwnershipTransfers } from '#lib/server/services/api-key-ownership.ts';

export const GET: RequestHandler = async (event) => {
	requireUser(event);
	const { incoming, outgoing } = await listOwnershipTransfers(
		event.locals.db,
		toServiceActor(event)
	);
	return ok({ incoming, outgoing });
};
