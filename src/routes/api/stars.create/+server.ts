import { error } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import {
	requireAuth,
	parseBody,
	ok,
	fail,
	buildGamificationMeta,
} from '#lib/server/api-helpers.ts';
import { createStar } from '#lib/server/services/stars.ts';
import { awardPoints } from '#lib/server/gamification/gamification-engine.ts';
import { GAMIFICATION_ACTIONS } from '#lib/server/gamification/actions.ts';

const Schema = z.object({ documentId: z.string().uuid() });

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const star = await createStar(
		event.locals.db,
		{ userId: user.id, teamId: user.teamId, isSystemAdmin: user.isSystemAdmin ?? false },
		parsed.data.documentId
	);
	if (!star) throw error(404, 'Document not found');

	const award = await awardPoints(
		event.locals.db,
		user.id,
		user.teamId,
		GAMIFICATION_ACTIONS.DOCUMENT_STARRED,
		parsed.data.documentId,
		'document'
	);

	return ok(star, 201, buildGamificationMeta(award));
};
