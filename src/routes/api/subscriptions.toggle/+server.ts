import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import {
	subscribe,
	unsubscribe,
	isSubscribed,
	subscribeSchema,
} from '#lib/server/services/subscriptions.ts';

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = subscribeSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const target = { documentId: parsed.data.documentId, collectionId: parsed.data.collectionId };
	const already = await isSubscribed(event.locals.db, user.id, target);

	if (already) {
		await unsubscribe(event.locals.db, user.id, { ...target, event: parsed.data.event });
		return ok({ subscribed: false });
	}

	await subscribe(event.locals.db, user.id, user.teamId, {
		...target,
		event: parsed.data.event,
	});
	return ok({ subscribed: true });
};
