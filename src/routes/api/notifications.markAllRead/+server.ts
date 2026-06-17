import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '$lib/server/api-helpers';
import { markAllRead } from '$lib/server/services/notifications';

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	await markAllRead(event.locals.db, user.id, user.teamId);
	return ok({ success: true });
};
