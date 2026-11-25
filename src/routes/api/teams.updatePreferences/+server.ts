import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import {
	updateTeamPreferences,
	MIN_HISTORY_VERSIONS_KEPT,
	MAX_HISTORY_VERSIONS_KEPT,
} from '#lib/server/services/teams.ts';
import { z } from 'zod';

const schema = z
	.object({
		defaultDocWidth: z.enum(['normal', 'wide']).optional(),
		defaultLanguage: z.string().min(2).max(10).optional(),
		historyVersionsKept: z
			.number()
			.int()
			.min(MIN_HISTORY_VERSIONS_KEPT)
			.max(MAX_HISTORY_VERSIONS_KEPT)
			.optional(),
	})
	.strict();

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'settings.team_edit')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const preferences = await updateTeamPreferences(event.locals.db, user.teamId, parsed.data);
	if (!preferences) return fail('Team not found', 404);

	return ok({ preferences });
};
