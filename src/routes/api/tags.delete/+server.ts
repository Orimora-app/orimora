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
import { deleteTag } from '$lib/server/services/tags';
import { DeleteTagSchema } from '$lib/server/schemas/tags';

/**
 * Closes F-03-028 (P0) AND its dependent F-03-028b (P2):
 * - F-03-028 was the route-layer cap gap (Viewer could delete any tag) —
 *   patched as quick-win with `tag.manage` cap-check.
 * - F-03-028b was the carry-over: restricted-Tag ACLs (`tag_permissions`)
 *   were never consulted, so a tag.manage holder could delete a Restricted
 *   Tag they had no ACL grant on.
 *
 * The Tag-Welle migration routes the delete through `assertTagAccess(admin,
 * capability: 'tag.manage')` in the service. The `admin` requirement (vs.
 * `write` on update) reflects the irreversibility of a cascade-delete on
 * `documentTags`/`collectionTags`. The route-layer cap-check stays as
 * fast-fail / defense-in-depth (ADR 0003 § 7).
 */
export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'tag.manage')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = DeleteTagSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		await deleteTag(event.locals.db, toServiceActor(event), parsed.data.id);
		return ok({ id: parsed.data.id });
	} catch (err) {
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
