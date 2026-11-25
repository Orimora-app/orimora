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
import { createPushEndpoint } from '#lib/server/services/push-endpoints.ts';
import { SsrfError } from '#lib/server/utils/ssrf.ts';

/**
 * POST /api/push.endpoints.create — create a "Senden an" push endpoint.
 * Endpoint management is gated on `publishing.manage` (admin); the secret is
 * returned ONCE. URL is SSRF-validated in the service.
 */
const Schema = z.object({
	label: z.string().min(1).max(100),
	url: z.string().url(),
	secret: z.string().min(16).optional(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireUser(event);
	if (!can(capabilityUserFromLocals(event.locals), 'publishing.manage')) {
		return fail('Insufficient permissions', 403);
	}
	const parsed = Schema.safeParse(await parseBody(event));
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const { endpoint, secret } = await createPushEndpoint(
			event.locals.db,
			user.teamId,
			user.id,
			parsed.data
		);
		return ok({ ...endpoint, secret }, 201);
	} catch (err) {
		if (err instanceof SsrfError) return fail(`Endpoint URL rejected: ${err.message}`, 400);
		throw err;
	}
};
