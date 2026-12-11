/**
 * GET /api/v1/webhooks – list webhooks for the authenticated team.
 * Supports API-key auth so n8n can verify webhook registration via webhookMethods.checkExists.
 */
import type { RequestHandler } from '@sveltejs/kit';

import { requireApiOrCapability } from '#lib/server/api-helpers.ts';
import { listWebhooks } from '#lib/server/services/webhooks.ts';

export const GET: RequestHandler = async (event) => {
	// The webhooks of a team (names, target URLs) are an admin surface, as in the
	// settings UI: the caller's user needs `developer.webhook`. A key acts as its
	// owner, so a read key or a folder-share token of someone without it sees none.
	const { user } = await requireApiOrCapability(event, {
		capability: 'developer.webhook',
		scope: 'read',
	});

	const webhooks = await listWebhooks(event.locals.db, user.teamId);
	return Response.json({ data: webhooks });
};
