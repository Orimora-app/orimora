import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	buildGamificationMeta,
	toServiceActor,
	mapAppError,
} from '#lib/server/api-helpers.ts';
import { archiveDocument } from '#lib/server/services/documents.ts';
import { awardPoints } from '#lib/server/gamification/gamification-engine.ts';
import { GAMIFICATION_ACTIONS } from '#lib/server/gamification/actions.ts';

const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	// ADR 0003 § 7 — `archiveDocument` enforces capability + ACL + owner-bypass
	// inside the service via `assertResourceAccess` and an extra `_any`-cap gate
	// for non-owners. No route-level cap-check needed.
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	let result;
	try {
		result = await archiveDocument(event.locals.db, toServiceActor(event), parsed.data.id);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
	if (!result) return fail('Document not found or already archived', 404);

	const award = await awardPoints(
		event.locals.db,
		user.id,
		user.teamId,
		GAMIFICATION_ACTIONS.DOCUMENT_ARCHIVED,
		parsed.data.id,
		'document'
	);

	return ok(result, 200, buildGamificationMeta(award));
};
