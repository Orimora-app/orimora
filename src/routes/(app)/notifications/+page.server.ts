import type { PageServerLoad } from './$types';
import { listNotifications, countUnread, markAllRead } from '#lib/server/services/notifications.ts';
import type { Actions } from './$types';
import { redirect } from '@sveltejs/kit';

const PAGE_SIZE = 30;

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirect(303, '/login');

	const userId = locals.user.id;
	const teamId = locals.user.teamId!;
	const onlyUnread = url.searchParams.get('filter') === 'unread';

	const [initialItems, unreadCount] = await Promise.all([
		listNotifications(locals.db, userId, teamId, { onlyUnread, offset: 0 }),
		countUnread(locals.db, userId, teamId),
	]);

	return {
		notifications: initialItems.map((n) => ({
			...n,
			createdAt: n.createdAt.toISOString(),
		})),
		unreadCount,
		hasMore: initialItems.length === PAGE_SIZE,
		filter: onlyUnread ? 'unread' : 'all',
	};
};

export const actions: Actions = {
	markAllRead: async ({ locals }) => {
		if (!locals.user?.teamId) redirect(303, '/login');
		await markAllRead(locals.db, locals.user.id, locals.user.teamId);
		return { success: true };
	},
};
