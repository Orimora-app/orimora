import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { toggleWebhook } from '#lib/server/services/webhooks.ts';

const Schema = z.object({
	id: z.string().uuid(),
	enabled: z.boolean(),
});

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'developer.webhook')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail('Invalid input');

	const toggled = await toggleWebhook(
		event.locals.db,
		parsed.data.id,
		user.teamId,
		parsed.data.enabled
	);
	if (!toggled) return fail('Webhook not found', 404);
	return ok({ id: parsed.data.id, enabled: parsed.data.enabled });
};
