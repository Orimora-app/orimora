import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { markRead } from '#lib/server/services/notifications.ts';

const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail('Invalid notification ID');

	const marked = await markRead(event.locals.db, parsed.data.id, user.id);
	if (!marked) return fail('Notification not found', 404);
	return ok({ id: parsed.data.id });
};
