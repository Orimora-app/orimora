import { error, type RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, ok } from '$lib/server/api-helpers';
import { unregisterSubscription } from '$lib/server/services/web-push';

const UnsubscribeSchema = z.object({
	endpoint: z.string().url().max(2000),
});

/**
 * Removes a single browser subscription. Always returns 200 even if the
 * row was already gone — the browser may call this on permission-revoke
 * events without coordination.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);

	const json = await event.request.json().catch(() => null);
	const parsed = UnsubscribeSchema.safeParse(json);
	if (!parsed.success) {
		throw error(400, { message: 'Invalid endpoint' });
	}

	await unregisterSubscription(event.locals.db, user.id, parsed.data.endpoint);
	return ok({ success: true });
};
