import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireUser,
	parseBody,
	ok,
	fail,
	capabilityUserFromLocals,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { deleteWebhook } from '#lib/server/services/webhooks.ts';
import { hasScope } from '#lib/server/services/api-keys.ts';

const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	const apiKey = event.locals.apiKey;

	if (apiKey) {
		if (!hasScope(apiKey, 'write')) return fail('API key lacks write scope', 403);
	} else {
		const cu = capabilityUserFromLocals(event.locals);
		if (!can(cu, 'developer.webhook')) return fail('Insufficient permissions', 403);
	}

	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail('Invalid webhook ID');

	const deleted = await deleteWebhook(event.locals.db, parsed.data.id, user.teamId);
	if (!deleted) return fail('Webhook not found', 404);
	return ok({ id: parsed.data.id });
};
