import type { RequestHandler } from './$types';
import { requireAuth, ok, fail, parseBody } from '#lib/server/api-helpers.ts';
import { mergeUserPreferences, preferencesPatchSchema } from '#lib/server/services/users.ts';

/**
 * PATCH/POST /api/users.preferences – merges allowed keys into users.preferences JSONB.
 *
 * Edge-validation against `preferencesPatchSchema` (closes F-03-008): the route
 * rejects unknown keys / wrong types with a 400 + actionable Zod issues *before*
 * touching the DB. The service still calls `.safeParse()` on its own arg as
 * defense-in-depth — both layers share the SAME schema export so they cannot drift.
 */
export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = preferencesPatchSchema.safeParse(body);
	if (!parsed.success) {
		const msg = parsed.error.issues
			.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
			.join('; ');
		return fail(`Invalid preferences: ${msg}`, 400);
	}

	const updated = await mergeUserPreferences(event.locals.db, user.id, user.teamId, parsed.data);
	if (!updated) return fail('Preferences update rejected – user not found', 404);

	return ok(updated);
};
