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
import { duplicateDocument } from '#lib/server/services/document-copy.ts';
import { awardPoints } from '#lib/server/gamification/gamification-engine.ts';
import { GAMIFICATION_ACTIONS } from '#lib/server/gamification/actions.ts';

const Schema = z.object({ id: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	// ADR 0003 § 7 — `duplicateDocument` enforces read on the source +
	// document.create capability. Closes F-03-023 (route had only requireAuth).
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	let copy;
	try {
		copy = await duplicateDocument(event.locals.db, toServiceActor(event), parsed.data.id);
	} catch (err) {
		const denied = mapAppError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
	if (!copy) return fail('Document not found', 404);

	const award = await awardPoints(
		event.locals.db,
		user.id,
		user.teamId,
		GAMIFICATION_ACTIONS.DOCUMENT_DUPLICATED,
		copy.id,
		'document'
	);

	return ok(copy, 201, buildGamificationMeta(award));
};
