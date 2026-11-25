import type { RequestHandler } from '@sveltejs/kit';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { toggleTagFavorite } from '#lib/server/services/tags.ts';
import { ToggleTagFavoriteSchema } from '#lib/server/schemas/tags.ts';

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = ToggleTagFavoriteSchema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const tagFavorites = await toggleTagFavorite(
		event.locals.db,
		user.id,
		user.teamId,
		parsed.data.id
	);

	return ok({ tagFavorites });
};
