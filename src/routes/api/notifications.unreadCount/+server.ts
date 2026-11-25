import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '#lib/server/api-helpers.ts';
import { countUnread } from '#lib/server/services/notifications.ts';

/**
 * Returns the current unread notification count for the authenticated user.
 * Lightweight endpoint used by the layout client load to keep the bell badge
 * in sync without re-running the full sidebar server load.
 */
export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const count = await countUnread(event.locals.db, user.id, user.teamId);
	return ok({ count });
};
