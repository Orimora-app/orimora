import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	buildGamificationMeta,
	toServiceActor,
	mapAccessDeniedError,
} from '$lib/server/api-helpers';
import { duplicateDocument } from '$lib/server/services/documents';
import { awardPoints } from '$lib/server/gamification/service';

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
		const denied = mapAccessDeniedError(err, event);
		if (denied) return fail(denied.message, denied.status);
		throw err;
	}
	if (!copy) return fail('Document not found', 404);

	const award = await awardPoints(
		event.locals.db,
		user.id,
		user.teamId,
		'document_duplicated',
		copy.id,
		'document'
	);

	return ok(copy, 201, buildGamificationMeta(award));
};
