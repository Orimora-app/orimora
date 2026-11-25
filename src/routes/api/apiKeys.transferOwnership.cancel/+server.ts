/**
 * POST /api/apiKeys.transferOwnership.cancel — cancel/decline a pending transfer (E7).
 * Cookie-session only. Allowed for any party (recipient, original owner, initiator)
 * or a team admin — enforced in the service. Intentionally NOT capability-gated so
 * a recipient can always decline a transfer aimed at them.
 */
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { cancelOwnershipTransfer } from '#lib/server/services/api-key-ownership.ts';

const Schema = z.object({ transferId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	requireUser(event);

	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const transfer = await cancelOwnershipTransfer(
			event.locals.db,
			toServiceActor(event),
			parsed.data
		);
		return ok({ id: transfer.id, status: transfer.status });
	} catch (err) {
		const m = mapAppError(err, event);
		if (m) return fail(m.message, m.status);
		throw err;
	}
};
