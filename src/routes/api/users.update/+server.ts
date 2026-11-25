import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireAuth, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { updateUser } from '#lib/server/services/users.ts';

const Schema = z.object({
	name: z.string().min(1).max(255).optional(),
});

export const POST: RequestHandler = async (event) => {
	const { user } = requireAuth(event);
	const body = await parseBody(event);
	const parsed = Schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const updated = await updateUser(event.locals.db, user.id, user.teamId, parsed.data);
	if (!updated) return fail('User not found', 404);

	return ok(updated);
};
