import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok, parseQuery } from '#lib/server/api-helpers.ts';
import { listNotifications, countUnread } from '#lib/server/services/notifications.ts';
import { z } from 'zod';

const querySchema = z.object({
	unread: z.enum(['0', '1']).optional(),
	offset: z.coerce.number().int().min(0).default(0),
});

export const GET: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const query = parseQuery(event, querySchema);
	const onlyUnread = query.unread === '1';
	const offset = query.offset;

	const [items, unreadCount] = await Promise.all([
		listNotifications(event.locals.db, user.id, user.teamId, { onlyUnread, offset }),
		countUnread(event.locals.db, user.id, user.teamId),
	]);

	return ok({ notifications: items, unreadCount, offset, hasMore: items.length === 30 });
};
