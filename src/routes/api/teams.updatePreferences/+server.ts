import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '$lib/server/api-helpers';
import { can } from '$lib/server/policies';
import { teams } from '$lib/server/db/schema';
import { eq } from 'drizzle-orm';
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

	const [row] = await event.locals.db
		.select({ preferences: teams.preferences })
		.from(teams)
		.where(eq(teams.id, user.teamId))
		.limit(1);
	if (!row) return fail('Team not found', 404);

	const base =
		row.preferences && typeof row.preferences === 'object' && !Array.isArray(row.preferences)
			? (row.preferences as Record<string, unknown>)
			: {};
	const next = { ...base, ...parsed.data };

	const [updated] = await event.locals.db
		.update(teams)
		.set({ preferences: next, updatedAt: new Date() })
		.where(eq(teams.id, user.teamId))
		.returning({ preferences: teams.preferences });

	return ok(updated);
};
