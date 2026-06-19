import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { updateTeamPreferences } from '$lib/server/services/teams';
import { z } from 'zod';

const MIN_REVISIONS = 5;
const MAX_REVISIONS = 500;
const DEFAULT_MAX_REVISIONS = 50;

const schema = z
	.object({
		defaultDocWidth: z.enum(['normal', 'wide']).optional(),
		defaultLanguage: z.string().min(2).max(10).optional(),
		maxRevisionsPerDocument: z
			.number()
			.int()
			.min(MIN_REVISIONS)
			.max(MAX_REVISIONS)
			.optional()
			.describe(
				`Max revision snapshots kept per document (default ${DEFAULT_MAX_REVISIONS})`
			),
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
