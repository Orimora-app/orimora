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
import { updatePushEndpoint } from '#lib/server/services/push-endpoints.ts';
import { SsrfError } from '#lib/server/utils/ssrf.ts';

/** POST /api/push.endpoints.update — update a push endpoint (publishing.manage). */
const Schema = z.object({
	id: z.string().uuid(),
	label: z.string().min(1).max(100).optional(),
	url: z.string().url().optional(),
	secret: z.string().min(16).optional(),
	enabled: z.boolean().optional(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	if (!can(capabilityUserFromLocals(event.locals), 'publishing.manage')) {
		return fail('Insufficient permissions', 403);
	}
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');
	const { id, ...patch } = parsed.data;

	try {
		const endpoint = await updatePushEndpoint(event.locals.db, user.teamId, id, user.id, patch);
		if (!endpoint) return fail('Endpoint not found', 404);
		return ok(endpoint);
	} catch (err) {
		if (err instanceof SsrfError) return fail(`Endpoint URL rejected: ${err.message}`, 400);
		throw err;
	}
};
