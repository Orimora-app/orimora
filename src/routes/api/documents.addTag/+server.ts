import type { RequestHandler } from '@sveltejs/kit';
import {
	requireCapabilityUser,
	parseBody,
	ok,
	fail,
	toServiceActor,
	mapAppError,
	buildGamificationMeta,
} from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { addTagToDocument } from '#lib/server/services/tags.ts';
import { AddDocumentTagSchema } from '#lib/server/schemas/tags.ts';
import { awardPoints } from '#lib/server/gamification/gamification-engine.ts';
import { GAMIFICATION_ACTIONS } from '#lib/server/gamification/actions.ts';

/**
 * Tag-Welle migration: the tag-ACL + document-write checks now live in the
 * service via `assertTagAccess` + `assertResourceAccess`. The pre-fix code
 * inlined the ACL lookup here AND re-implemented `getUserGroupIds` against
 * the wrong scope (no `teamId`); both are gone.
 *
 * Route-layer cap-check stays as fast-fail / defense-in-depth (ADR 0003 § 7).
 */
export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'tag.use')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = AddDocumentTagSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	let result: { documentId: string; tagId: string };
	try {
		result = await addTagToDocument(
			event.locals.db,
			toServiceActor(event),
			parsed.data.documentId,
			parsed.data.tagId
		);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}

	const award = await awardPoints(
		event.locals.db,
		user.id,
		user.teamId,
		GAMIFICATION_ACTIONS.DOCUMENT_TAGGED,
		parsed.data.documentId,
		'document'
	);
	return ok(result, 200, buildGamificationMeta(award));
};
