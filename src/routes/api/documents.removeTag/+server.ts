import { error } from '@sveltejs/kit';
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
import { removeTagFromDocument } from '#lib/server/services/tags.ts';
import { RemoveDocumentTagSchema } from '#lib/server/schemas/tags.ts';

/**
 * Closes the previously-undetected route gap (Tag-Welle, F-03-031): pre-fix
 * `documents.removeTag` was gated on `requireAuth` ONLY — any signed-in user
 * (Viewer included) could detach any tag from any document. The fix:
 *
 *   1. Route-layer `tag.use` cap-check (mirrors `documents.addTag`).
 *   2. Service-layer `assertTagAccess(write) + assertResourceAccess(write)`
 *      via the ADR-0003 migration in `removeTagFromDocument`.
 *
 * Both layers fail-closed; route-layer stays as fast-fail / defense-in-depth.
 */
export const POST: RequestHandler = async (event) => {
	const { capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'tag.use')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = RemoveDocumentTagSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	try {
		const result = await removeTagFromDocument(
			event.locals.db,
			toServiceActor(event),
			parsed.data.documentId,
			parsed.data.tagId
		);
		if (!result) throw error(404, 'Tag assignment not found');
		return ok({ removed: true });
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
};
