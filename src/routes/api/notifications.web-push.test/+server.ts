import { error, type RequestHandler } from '@sveltejs/kit';
import { requireAuth, ok } from '$lib/server/api-helpers';
import { isWebPushConfigured, config } from '$lib/server/config';
import { sendPush, countSubscriptions } from '$lib/server/services/web-push';

/**
 * Sends a synthetic push to all of the current user's registered browsers.
 * Useful as a "Test connection" button in the settings UI – mirrors the
 * pattern we use for AI providers and email.
 */
export const POST: RequestHandler = async (event) => {
	if (!isWebPushConfigured()) {
		throw error(503, { message: 'Web Push is not configured on this server' });
	}

	const { user } = requireAuth(event);

	const subs = await countSubscriptions(event.locals.db, user.id);
	if (subs === 0) {
		return ok({ delivered: 0, subscriptions: 0 });
	}

	const delivered = await sendPush(event.locals.db, user.id, {
		title: 'Orimora',
		body: 'Test notification — Web Push works on this device.',
		url: `${config.appUrl}/`,
		tag: 'orimora-test',
	});

	return ok({ delivered, subscriptions: subs });
};
