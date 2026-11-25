import type { RequestHandler } from './$types';
import { requireAuth, ok, fail, buildGamificationMeta } from '#lib/server/api-helpers.ts';
import { z } from 'zod';
import { completeRequiredDocument } from '#lib/server/services/required-documents.ts';
import { awardPoints } from '#lib/server/gamification/gamification-engine.ts';
import { GAMIFICATION_ACTIONS } from '#lib/server/gamification/actions.ts';

const CompleteSchema = z.object({
	requiredDocumentId: z.string().uuid(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);

	const body = await event.request.json();
	const parsed = CompleteSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const success = await completeRequiredDocument(
		event.locals.db,
		parsed.data.requiredDocumentId,
		user.id,
		user.teamId
	);
	if (!success) return fail('Could not complete required document');

	const award = await awardPoints(
		event.locals.db,
		user.id,
		user.teamId,
		GAMIFICATION_ACTIONS.REQUIRED_DOCUMENT_COMPLETED,
		parsed.data.requiredDocumentId,
		'required_document'
	);

	return ok({ completed: true }, 200, buildGamificationMeta(award));
};
