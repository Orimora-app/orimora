/**
 * GET /api/v1/webhooks – list webhooks for the authenticated team.
 * Supports API-key auth so n8n can verify webhook registration via webhookMethods.checkExists.
 */
import type { RequestHandler } from '@sveltejs/kit';
import { json } from '@sveltejs/kit';
import { requireUser } from '$lib/server/api-helpers';
import { listWebhooks } from '$lib/server/services/webhooks';
import { hasScope } from '$lib/server/services/api-keys';

const restError = (message: string, status = 400) => json({ error: message }, { status });

export const GET: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;
	if (apiKey && !hasScope(apiKey, 'read')) return restError('API key lacks read scope', 403);

	const webhooks = await listWebhooks(event.locals.db, user.teamId);
	return json({ data: webhooks });
};
