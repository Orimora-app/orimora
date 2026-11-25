import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { updateTag } from '#lib/server/services/tags.ts';
import { UpdateTagSchema } from '#lib/server/schemas/tags.ts';

/**
 * Closes the update-half of F-03-029 (P1) AND the per-tag ACL gap that was
 * carried over into the Tag-Welle: rename/recolor was previously gated on
 * `requireAuth` (then `tag.manage` cap-only) — restricted tag ACLs were
 * never consulted. The service-layer migration to ADR 0003 routes both
 * the cap and the ACL through `assertTagAccess` (write + tag.manage cap).
 *
 * Route-layer cap-check stays as fast-fail / defense-in-depth (ADR 0003 § 7).
 */
export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'tag.manage')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = UpdateTagSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const result = await updateTag(event.locals.db, toServiceActor(event), parsed.data.id, {
			name: parsed.data.name,
			color: parsed.data.color,
		});
		if (result === 'duplicate') return fail('A tag with this name already exists', 409);
		return ok(result);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
