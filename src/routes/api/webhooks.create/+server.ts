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
import { createWebhook } from '#lib/server/services/webhooks.ts';
import { WEBHOOK_EVENTS } from '#lib/server/db/schema/index.ts';
import { hasScope } from '#lib/server/services/api-keys.ts';
import { SsrfError } from '#lib/server/utils/ssrf.ts';

const Schema = z.object({
	name: z.string().min(1).max(100),
	url: z.string().url(),
	events: z.array(z.union([z.enum(WEBHOOK_EVENTS), z.literal('*')])).min(1),
	/** Optional bring-your-own secret (min 16 chars). If omitted, one is generated. */
	secret: z.string().min(16).optional(),
});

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
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	let wh;
	try {
		wh = await createWebhook(event.locals.db, user.teamId, user.id, parsed.data);
	} catch (err) {
		if (err instanceof SsrfError) {
			return fail(`Webhook URL rejected: ${err.message}`, 400);
		}
		throw err;
	}
	// Return secret only on creation
	return ok(
		{ id: wh.id, name: wh.name, url: wh.url, secret: wh.secret, events: parsed.data.events },
		201
	);
};
