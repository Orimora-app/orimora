import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { createTag } from '$lib/server/services/tags';
import { CreateTagSchema } from '$lib/server/schemas/tags';

/**
 * Closes the create-half of F-03-029 (P1): Viewer could spam tags via
 * `requireAuth`-only check. Cap `tag.create` is in the default Members set
 * (so normal contributors are unaffected) but excluded from Viewers.
 *
 * Service-layer cap-check (ADR 0003 Tag-Welle) is now authoritative; the
 * route-layer check below stays as fast-fail / defense-in-depth (ADR 0003 § 7).
 */
export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'tag.create')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = CreateTagSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const tag = await createTag(
			event.locals.db,
			toServiceActor(event),
			parsed.data.name,
			parsed.data.color ?? null
		);
		return ok(tag, 201);
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
